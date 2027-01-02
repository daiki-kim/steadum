// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TextField } from "@/ui";
import { SaveStatus } from "@/ui/save";

import { renderWithIntl } from "../../tests/support/render";
import { ApiError } from "./api";
import { MutationQueue, memoryStorage, type MutationRequest, type QueueJob, type QueueSender, type QueueStorage } from "./mutation-queue";
import { AppDataProvider, MutationQueueProvider, useMutationQueue } from "./provider";
import { UnsentChangesIndicator } from "./unsent-changes-indicator";
import { useSaveAction, useSaveField, useUnsentForSignOut } from "./use-save-field";

vi.mock("next/navigation", () => ({ usePathname: () => "/today" }));

type Call = { job: QueueJob; resolve: (data: unknown) => void; reject: (error: unknown) => void };

function scripted() {
  const calls: Call[] = [];
  const send: QueueSender = (job) =>
    new Promise((resolve, reject) => {
      calls.push({ job: structuredClone(job), resolve: (data) => resolve({ status: 200, data, replayed: false }), reject });
    });
  return { send, calls };
}

const offline = () => new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });

function NameField({ value = "", autosaveMs, version = 1 }: { value?: string; autosaveMs?: number; version?: number }) {
  const field = useSaveField({
    slot: "menu.name",
    label: "メニュー名",
    value,
    autosaveMs,
    validate: (draft) => (draft.trim() === "" ? "メニュー名を入力してください" : null),
    toRequest: (draft) => ({ method: "PATCH", path: "/api/v1/menus/1", body: { name: draft, version } }),
    fromCurrent: (current) => (current as { name: string }).name,
  });
  return (
    <div>
      <TextField label="メニュー名" value={field.draft} error={field.error ?? undefined} onChange={(event) => field.setDraft(event.target.value)} />
      <button type="button" onClick={field.submit}>
        保存
      </button>
      <SaveStatus state={field.state} label="メニュー名" reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      {field.conflict ? (
        <>
          <p data-testid="latest">{String(field.conflict.latest)}</p>
          <button type="button" onClick={field.conflict.useLatest}>
            最新
          </button>
          <button type="button" onClick={field.conflict.keepMine}>
            上書き
          </button>
        </>
      ) : null}
    </div>
  );
}

function withQueue(queue: MutationQueue, children: ReactNode) {
  return (
    <AppDataProvider queue={queue}>
      <UnsentChangesIndicator />
      {children}
    </AppDataProvider>
  );
}

afterEach(() => {
  vi.useRealTimers();
});

function PrefilledName({ initialDraft }: { initialDraft: string }) {
  const field = useSaveField({
    slot: "foods:copy",
    label: "食品",
    value: "",
    initialDraft,
    validate: (draft) => (draft.trim() === "" ? "名称を入力してください" : null),
    toRequest: (draft) => ({ method: "POST", path: "/api/v1/foods", body: { name: draft } }),
    clearOnSaved: true,
  });
  return (
    <div>
      <TextField label="名称" value={field.draft} onChange={(event) => field.setDraft(event.target.value)} />
      <button type="button" onClick={field.submit}>
        作成
      </button>
      <SaveStatus state={field.state} label="食品" reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
    </div>
  );
}

describe("useSaveField with initialDraft (FOOD-18: a prefilled create)", () => {
  it("shows the prefilled input and sends it on an untouched submit", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <PrefilledName initialDraft="ごはん(精白米)" />));
    expect(screen.getByLabelText("名称")).toHaveValue("ごはん(精白米)");
    await userEvent.click(screen.getByRole("button", { name: "作成" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.job.request.body).toEqual({ name: "ごはん(精白米)" });
  });

  it("sends the prefilled input typed back to as it was", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <PrefilledName initialDraft="ごはん" />));
    const input = screen.getByLabelText("名称");
    await userEvent.type(input, "x");
    await userEvent.type(input, "{Backspace}");
    expect(input).toHaveValue("ごはん");
    await userEvent.click(screen.getByRole("button", { name: "作成" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.job.request.body).toEqual({ name: "ごはん" });
  });

  it("shows the slot's unsent create, not the prefill, when the form comes back to it (and keeps its state)", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <PrefilledName initialDraft="ごはん" />));
    await userEvent.type(screen.getByLabelText("名称"), "(自分用)");
    await userEvent.click(screen.getByRole("button", { name: "作成" }));
    await act(async () => calls[0]!.reject(offline()));
    view.rerender(withQueue(queue, <p>別の画面</p>));
    view.rerender(withQueue(queue, <PrefilledName initialDraft="ごはん" />));
    expect(screen.getByLabelText("名称")).toHaveValue("ごはん(自分用)");
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "networkError");
    // Create again resends that create (same key), never the prefill over it.
    await userEvent.click(screen.getByRole("button", { name: "作成" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.job.idempotencyKey).toBe(calls[0]!.job.idempotencyKey);
    expect(calls[1]!.job.request.body).toEqual({ name: "ごはん(自分用)" });
  });

  it("starts from the prefill again after the slot's create was saved, and sends it untouched as a new create", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <PrefilledName initialDraft="ごはん" />));
    await userEvent.click(screen.getByRole("button", { name: "作成" }));
    await act(async () => calls[0]!.resolve({ id: "a" }));
    view.rerender(withQueue(queue, <p>別の画面</p>));
    view.rerender(withQueue(queue, <PrefilledName initialDraft="ごはん" />));
    expect(screen.getByLabelText("名称")).toHaveValue("ごはん");
    await userEvent.click(screen.getByRole("button", { name: "作成" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
  });
});

describe("useSaveField", () => {
  it("goes idle → editing → saving → saved", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    expect(screen.getByLabelText("メニュー名")).toHaveValue("朝食");
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "idle");

    await userEvent.type(screen.getByLabelText("メニュー名"), "セット");
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "editing");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "saving");
    expect(calls[0]!.job.request.body).toEqual({ name: "朝食セット", version: 1 });
    await act(async () => calls[0]!.resolve({ name: "朝食セット", version: 2 }));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "saved");
    expect(screen.getByLabelText("メニュー名")).toHaveValue("朝食セット");
  });

  it("rejects empty input locally, next to the field, without sending", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.clear(screen.getByLabelText("メニュー名"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls).toHaveLength(0);
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "validationError");
    expect(screen.getByLabelText("メニュー名")).toHaveAccessibleDescription("メニュー名を入力してください");
  });

  it("keeps the input through a network failure, navigation and a reload, and resends with the same key", async () => {
    const storage: QueueStorage = memoryStorage();
    const first = scripted();
    const queue = new MutationQueue({ send: first.send, storage });
    const view = renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "セット");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => first.calls[0]!.reject(offline()));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "networkError");
    expect(screen.getByRole("region", { name: "未送信の変更が 1 件あります" })).toHaveTextContent("メニュー名");

    // Another screen: the field unmounts, the shell (and the queue) stay.
    view.rerender(withQueue(queue, <p>別の画面</p>));
    expect(screen.getByRole("region", { name: "未送信の変更が 1 件あります" })).toBeInTheDocument();
    // Back: the field shows the unsent input, not the server's value.
    view.rerender(withQueue(queue, <NameField value="朝食" />));
    expect(screen.getByLabelText("メニュー名")).toHaveValue("朝食セット");
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "networkError");
    view.unmount();

    // Reload: a new queue on the same storage.
    const second = scripted();
    const reloaded = new MutationQueue({ send: second.send, storage });
    renderWithIntl(withQueue(reloaded, <NameField value="朝食" />));
    await waitFor(() => expect(screen.getByLabelText("メニュー名")).toHaveValue("朝食セット"));
    // The provider resends what it restored, under the original key.
    await waitFor(() => expect(second.calls).toHaveLength(1));
    expect(second.calls[0]!.job.idempotencyKey).toBe(first.calls[0]!.job.idempotencyKey);
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "retrying");
    await act(async () => second.calls[0]!.resolve({ name: "朝食セット", version: 2 }));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "saved");
    expect(screen.queryByRole("region", { name: /未送信/ })).toBeNull();
  });

  it("retry from the field resends with the same key", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "!");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(offline()));
    await userEvent.click(screen.getByRole("button", { name: "メニュー名を再試行" }));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "retrying");
    expect(calls[1]!.job.idempotencyKey).toBe(calls[0]!.job.idempotencyKey);
  });

  it("autosaves after a pause, and saves at once when the field goes away mid-pause", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <NameField value="" autosaveMs={800} />));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(screen.getByLabelText("メニュー名"), "A");
    expect(calls).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(800));
    expect(calls).toHaveLength(1);
    await act(async () => calls[0]!.resolve({ version: 2 }));

    await user.type(screen.getByLabelText("メニュー名"), "B");
    view.rerender(withQueue(queue, <p>別の画面</p>));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.job.request.body).toMatchObject({ name: "AB" });
  });

  it("shows the latest value on a conflict and overwrites on request", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "2");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { name: "夕食", version: 4 } })));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "conflict");
    expect(screen.getByTestId("latest")).toHaveTextContent("夕食");
    await userEvent.click(screen.getByRole("button", { name: "上書き" }));
    expect(calls[1]!.job.request.body).toEqual({ name: "朝食2", version: 4 });
  });

  it("using the latest value drops my input", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "2");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { name: "夕食", version: 4 } })));
    await userEvent.click(screen.getByRole("button", { name: "最新" }));
    expect(queue.jobs()).toEqual([]);
    expect(screen.getByLabelText("メニュー名")).toHaveValue("夕食");
    view.rerender(withQueue(queue, <NameField value="夕食" version={4} />));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "idle");
  });

  it("reports an invalid value on an explicit submit even without typing", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="" />));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls).toHaveLength(0);
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "validationError");
  });

  it("does not resend a conflicted change on a plain submit (blur), leaving the choice to the user", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "2");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { name: "夕食", version: 4 } })));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls).toHaveLength(1);
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "conflict");
  });

  it("puts server field errors next to the input", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "!");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(new ApiError({ kind: "validation", status: 422, code: "validation_failed", retryable: false, fields: { name: "Too long" } })));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "validationError");
    expect(screen.getByLabelText("メニュー名")).toHaveAccessibleDescription("保存できない値です(入力を見直してください)。");
  });
});

function CreateField() {
  const field = useSaveField({
    slot: "menu.create",
    label: "新しいメニュー",
    value: "",
    clearOnSaved: true,
    toRequest: (draft: string) => ({ method: "POST", path: "/api/v1/menus", body: { name: draft } }),
  });
  return (
    <div>
      <TextField label="新しいメニュー名" value={field.draft} onChange={(event) => field.setDraft(event.target.value)} />
      <button type="button" onClick={field.submit}>
        追加
      </button>
    </div>
  );
}

function AddButton() {
  const action = useSaveAction({ slot: "menu.add", label: "メニュー", request: { method: "POST", path: "/api/v1/menus", body: { name: "A" } } });
  return (
    <button type="button" onClick={action.run}>
      追加する
    </button>
  );
}

function SignOut() {
  const unsent = useUnsentForSignOut();
  return (
    <div>
      <p data-testid="has-unsent">{String(unsent.hasUnsent)}</p>
      <button type="button" onClick={unsent.clear}>
        破棄してログアウト
      </button>
    </div>
  );
}

function DeleteButton() {
  const action = useSaveAction({ slot: "menu.delete", label: "メニュー", request: { method: "DELETE", path: "/api/v1/menus/1" }, confirm: true });
  return (
    <div>
      <button type="button" onClick={action.run}>
        削除
      </button>
      {action.confirming ? (
        <>
          <button type="button" onClick={action.confirm}>
            削除する
          </button>
          <button type="button" onClick={action.cancel}>
            やめる
          </button>
        </>
      ) : null}
      <SaveStatus state={action.state} label="メニュー" />
    </div>
  );
}

function ArchiveButton({ request = { method: "PATCH", path: "/api/v1/menus/1", body: { archived: true, version: 1 } } }: { request?: MutationRequest }) {
  const action = useSaveAction({ slot: "menu.archive", label: "アーカイブ", request });
  return (
    <div>
      <button type="button" onClick={action.run}>
        アーカイブ
      </button>
      {action.conflict ? (
        <>
          <p data-testid="current">{JSON.stringify(action.conflict.current)}</p>
          <button type="button" onClick={action.conflict.useLatest}>
            最新
          </button>
          {action.conflict.keepMine ? (
            <button type="button" onClick={action.conflict.keepMine}>
              上書き
            </button>
          ) : null}
        </>
      ) : null}
      <SaveStatus state={action.state} label="アーカイブ" />
    </div>
  );
}

const versionConflict = (current: unknown) => new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current });

describe("useSaveAction", () => {
  it("asks for confirmation before a destructive request", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <DeleteButton />));
    await userEvent.click(screen.getByRole("button", { name: "削除" }));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "confirming");
    expect(calls).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "idle");
    await userEvent.click(screen.getByRole("button", { name: "削除" }));
    await userEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(calls[0]!.job.request).toEqual({ method: "DELETE", path: "/api/v1/menus/1" });
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "saving");
  });

  it("offers the latest state on a conflict and resends on top of it as a new request on request", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <ArchiveButton />));
    await userEvent.click(screen.getByRole("button", { name: "アーカイブ" }));
    await act(async () => calls[0]!.reject(versionConflict({ archived: false, version: 3 })));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "conflict");
    expect(screen.getByTestId("current")).toHaveTextContent('{"archived":false,"version":3}');
    await userEvent.click(screen.getByRole("button", { name: "上書き" }));
    expect(calls[1]!.job.request.body).toEqual({ archived: true, version: 3 });
    expect(calls[1]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
  });

  it("offers no overwrite when the 409 names no version to build on", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <ArchiveButton />));
    await userEvent.click(screen.getByRole("button", { name: "アーカイブ" }));
    await act(async () => calls[0]!.reject(versionConflict({ archived: false })));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "conflict");
    expect(screen.getByRole("button", { name: "最新" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "上書き" })).toBeNull();
  });

  it("offers no overwrite for a request without a versioned body (DELETE)", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <ArchiveButton request={{ method: "DELETE", path: "/api/v1/menus/1" }} />));
    await userEvent.click(screen.getByRole("button", { name: "アーカイブ" }));
    await act(async () => calls[0]!.reject(versionConflict({ archived: false, version: 3 })));
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "conflict");
    expect(screen.queryByRole("button", { name: "上書き" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "最新" }));
    expect(queue.jobs()).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("offers the overwrite for a DELETE whose body carries a version, resending it on the latest version as a new request", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <ArchiveButton request={{ method: "DELETE", path: "/api/v1/menus/1", body: { version: 1 } }} />));
    await userEvent.click(screen.getByRole("button", { name: "アーカイブ" }));
    await act(async () => calls[0]!.reject(versionConflict({ name: "夕食", version: 5 })));
    await userEvent.click(screen.getByRole("button", { name: "上書き" }));
    expect(calls[1]!.job.request).toEqual({ method: "DELETE", path: "/api/v1/menus/1", body: { version: 5 } });
    expect(calls[1]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
  });

  it("using the latest state drops the action", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <ArchiveButton />));
    await userEvent.click(screen.getByRole("button", { name: "アーカイブ" }));
    await act(async () => calls[0]!.reject(versionConflict({ archived: true, version: 3 })));
    await userEvent.click(screen.getByRole("button", { name: "最新" }));
    expect(queue.jobs()).toEqual([]);
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "idle");
    expect(screen.queryByTestId("current")).toBeNull();
  });
});

describe("review fixes", () => {
  it("keeps what was typed while the previous create was in flight (clearOnSaved)", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <CreateField />));
    const input = screen.getByLabelText("新しいメニュー名");
    await userEvent.type(input, "朝食");
    await userEvent.click(screen.getByRole("button", { name: "追加" }));
    await userEvent.clear(input);
    await userEvent.type(input, "昼食");
    await act(async () => calls[0]!.resolve({ id: "1" }));
    expect(input).toHaveValue("昼食");
  });

  it("clears the input when what was saved is what it shows", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <CreateField />));
    await userEvent.type(screen.getByLabelText("新しいメニュー名"), "朝食");
    await userEvent.click(screen.getByRole("button", { name: "追加" }));
    await act(async () => calls[0]!.resolve({ id: "1" }));
    expect(screen.getByLabelText("新しいメニュー名")).toHaveValue("");
  });

  it("ignores a second tap on an action while it is being sent", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <AddButton />));
    await userEvent.click(screen.getByRole("button", { name: "追加する" }));
    await userEvent.click(screen.getByRole("button", { name: "追加する" }));
    await userEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(calls).toHaveLength(1);
    expect(queue.jobs()).toHaveLength(1);
  });

  it("asks before resending a change first sent so long ago that its key may have expired", async () => {
    let now = Date.parse("2026-11-28T00:00:00Z");
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage(), now: () => now });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "!");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(offline()));
    now += 21 * 60 * 60 * 1000;
    act(() => queue.retry());
    expect(calls).toHaveLength(1);
    // Re-render so the field reads the clock again.
    await userEvent.type(screen.getByLabelText("メニュー名"), "{backspace}!");
    expect(screen.getByRole("status")).toHaveTextContent("時間が経っているため、保存済みでないか確認してから再試行してください");
    await userEvent.click(screen.getByRole("button", { name: "メニュー名を確認して再試行" }));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.job.idempotencyKey).toBe(calls[0]!.job.idempotencyKey);
  });

  it("does not resend a change past the key lifetime on blur or re-submit, and says so app-wide", async () => {
    let now = Date.parse("2026-11-28T00:00:00Z");
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage(), now: () => now });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "!");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(offline()));
    now += 21 * 60 * 60 * 1000;
    await userEvent.type(screen.getByLabelText("メニュー名"), "?");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls).toHaveLength(1);
    expect(queue.jobs()).toEqual([expect.objectContaining({ status: "failed", draft: "朝食!?" })]);
    const region = screen.getByRole("region", { name: "未送信の変更が 1 件あります" });
    expect(region).toHaveTextContent("時間が経っているため自動では再試行しません");
    expect(region).not.toHaveTextContent("通信が戻ると自動で再試行します");
  });

  it("lists a refused change as refused, not as waiting for the network", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <NameField value="朝食" />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "!");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(new ApiError({ kind: "not_found", status: 404, code: "not_found", retryable: false })));
    const region = screen.getByRole("region", { name: "未送信の変更が 1 件あります" });
    expect(region).toHaveTextContent("保存できませんでした(画面で内容を確認してください)");
    expect(region).not.toHaveTextContent("通信が戻ると自動で再試行します");
    expect(region.querySelector("a")).toHaveAttribute("href", "/");
  });

  it("lets an explicit sign-out see unsent changes and clear them with their storage", async () => {
    const storage = memoryStorage();
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage });
    renderWithIntl(
      withQueue(
        queue,
        <>
          <NameField value="朝食" />
          <SignOut />
        </>,
      ),
    );
    expect(screen.getByTestId("has-unsent")).toHaveTextContent("false");
    await userEvent.type(screen.getByLabelText("メニュー名"), "!");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(offline()));
    expect(screen.getByTestId("has-unsent")).toHaveTextContent("true");
    await userEvent.click(screen.getByRole("button", { name: "破棄してログアウト" }));
    expect(queue.jobs()).toEqual([]);
    expect(storage.read()).toEqual([]);
    expect(screen.getByTestId("has-unsent")).toHaveTextContent("false");
  });
});

describe("MutationQueueProvider", () => {
  it("throws a clear error when used outside the provider", () => {
    function Orphan() {
      useMutationQueue();
      return null;
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderWithIntl(<Orphan />)).toThrow(/MutationQueueProvider/);
  });

  it("refuses a second, nested queue", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const queue = new MutationQueue({ send: vi.fn(), storage: memoryStorage() });
    expect(() =>
      renderWithIntl(
        <AppDataProvider queue={queue}>
          <MutationQueueProvider queue={queue}>
            <p />
          </MutationQueueProvider>
        </AppDataProvider>,
      ),
    ).toThrow(/only one queue/);
  });
});

function StartField({ resendAfterRefusal }: { resendAfterRefusal?: boolean }) {
  const field = useSaveField({
    slot: "goal.new",
    label: "新しい目標",
    value: "",
    resendAfterRefusal,
    validate: (draft: string) => (draft.trim() === "" ? "目標を入力してください" : null),
    toRequest: (draft: string) => ({ method: "POST", path: "/api/v1/goals", body: { name: draft } }),
  });
  return (
    <div>
      <TextField label="目標" value={field.draft} error={field.error ?? undefined} onChange={(event) => field.setDraft(event.target.value)} />
      <button type="button" onClick={field.submit}>
        始める
      </button>
      <SaveStatus state={field.state} label="新しい目標" reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      <p data-testid="page-error">{String(field.pageError)}</p>
    </div>
  );
}

const refusal = (kind: ApiError["kind"], status: number, code: string, extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {}) =>
  new ApiError({ kind, status, code, retryable: false, ...extra });

describe("useSaveField resendAfterRefusal", () => {
  async function refuseOnce(error: ApiError, resendAfterRefusal: boolean | undefined) {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <StartField resendAfterRefusal={resendAfterRefusal} />));
    await userEvent.type(screen.getByLabelText("目標"), "減量");
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    await act(async () => calls[0]!.reject(error));
    return { queue, calls };
  }

  it.each([undefined, false])("without the option (%s) does not resend a refused change on a plain submit", async (option) => {
    const { queue, calls } = await refuseOnce(refusal("conflict", 409, "active_goal_exists"), option);
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    expect(calls).toHaveLength(1);
    expect(queue.jobs()).toEqual([expect.objectContaining({ status: "rejected", draft: "減量" })]);
  });

  it.each([
    ["a refusal no field can show (409 without fields)", refusal("conflict", 409, "active_goal_exists"), "rejected"],
    ["a 404", refusal("not_found", 404, "not_found"), "rejected"],
    ["a 403", refusal("forbidden", 403, "forbidden"), "rejected"],
    ["a 400", refusal("bad_request", 400, "bad_request"), "rejected"],
    ["a 422", refusal("validation", 422, "validation_failed", { fields: { name: "Too long" } }), "invalid"],
  ] as const)("resends the same input after %s as a new request, replacing the refused one", async (_name, error, status) => {
    const { queue, calls } = await refuseOnce(error, true);
    expect(queue.jobs()).toEqual([expect.objectContaining({ status })]);
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.job.request).toEqual(calls[0]!.job.request);
    expect(calls[1]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
    expect(queue.jobs()).toEqual([expect.objectContaining({ status: "sending", draft: "減量" })]);
    expect(screen.getByLabelText("目標")).toHaveValue("減量");
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "saving");
    await act(async () => calls[1]!.resolve({ id: "g1" }));
    expect(queue.jobs()).toEqual([]);
    expect(document.querySelector("[data-state]")).toHaveAttribute("data-state", "saved");
  });

  it("resends a refused PATCH of a versioned record with the same body and a new key", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    function PatchField() {
      const field = useSaveField({
        slot: "menu.name",
        label: "メニュー名",
        value: "朝食",
        resendAfterRefusal: true,
        toRequest: (draft: string) => ({ method: "PATCH", path: "/api/v1/menus/1", body: { name: draft, version: 2 } }),
      });
      return (
        <div>
          <TextField label="メニュー名" value={field.draft} onChange={(event) => field.setDraft(event.target.value)} />
          <button type="button" onClick={field.submit}>
            保存
          </button>
        </div>
      );
    }
    renderWithIntl(withQueue(queue, <PatchField />));
    await userEvent.type(screen.getByLabelText("メニュー名"), "!");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(refusal("not_found", 404, "not_found")));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.job.request).toEqual({ method: "PATCH", path: "/api/v1/menus/1", body: { name: "朝食!", version: 2 } });
    expect(calls[1]!.job.idempotencyKey).not.toBe(calls[0]!.job.idempotencyKey);
  });

  it("still checks the input before resending", async () => {
    const { calls } = await refuseOnce(refusal("conflict", 409, "active_goal_exists"), true);
    await userEvent.clear(screen.getByLabelText("目標"));
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    expect(calls).toHaveLength(1);
    expect(screen.getByLabelText("目標")).toHaveAccessibleDescription("目標を入力してください");
  });

  it("does not resend a change the server says it already saved (idempotency key reused)", async () => {
    const { queue, calls } = await refuseOnce(refusal("idempotency_reused", 422, "idempotency_key_reused"), true);
    expect(screen.getByTestId("page-error")).toHaveTextContent("already_saved");
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    expect(calls).toHaveLength(1);
    expect(queue.jobs()).toEqual([expect.objectContaining({ status: "rejected" })]);
  });

  it("leaves a version conflict to the user's choice", async () => {
    const { queue, calls } = await refuseOnce(versionConflict({ name: "増量", version: 3 }), true);
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    expect(calls).toHaveLength(1);
    expect(queue.jobs()).toEqual([expect.objectContaining({ status: "conflict" })]);
  });

  it("sends nothing on a second submit while the resend is on its way", async () => {
    const { calls } = await refuseOnce(refusal("conflict", 409, "active_goal_exists"), true);
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    await userEvent.click(screen.getByRole("button", { name: "始める" }));
    expect(calls).toHaveLength(2);
  });
});

/** A record edited as a whole on a form (name + note), sent with the version its draft started from (FIX-1). */
type Rec = { name: string; note: string; version: number };
type RecDraft = { name: string; note: string };

function RecordForm({ record }: { record: Rec }) {
  const field = useSaveField<RecDraft, Rec>({
    slot: "menu:1:edit",
    label: "メニュー",
    value: { name: record.name, note: record.note },
    record,
    recordOf: (representation) => representation as Rec,
    toRequest: (draft, base) => ({ method: "PATCH", path: "/api/v1/menus/1", body: { ...draft, version: base.version } }),
    fromCurrent: (current) => ({ name: (current as Rec).name, note: (current as Rec).note }),
  });
  return (
    <div>
      <TextField label="名称" value={field.draft.name} onChange={(event) => field.setDraft({ ...field.draft, name: event.target.value })} />
      <TextField label="メモ" value={field.draft.note} onChange={(event) => field.setDraft({ ...field.draft, note: event.target.value })} />
      <p data-testid="base">{field.record.version}</p>
      <button type="button" onClick={field.submit}>
        保存
      </button>
      {field.conflict ? (
        <>
          <p data-testid="sent">{String(field.conflict.sentVersion)}</p>
          <button type="button" onClick={field.conflict.useLatest}>
            最新
          </button>
          <button type="button" onClick={field.conflict.keepMine}>
            上書き
          </button>
        </>
      ) : null}
      <button type="button" onClick={field.discard}>
        破棄
      </button>
    </div>
  );
}

describe("useSaveField record (the version the draft started from)", () => {
  const v1: Rec = { name: "Push", note: "", version: 1 };
  const theirs: Rec = { name: "Theirs", note: "", version: 2 };

  it("sends the version of the record the draft was typed on, not one read again while editing", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "mine");
    // Another device saved; the screen reads the record again while the input is unsaved.
    view.rerender(withQueue(queue, <RecordForm record={theirs} />));
    expect(screen.getByLabelText("名称")).toHaveValue("Push");
    expect(screen.getByTestId("base")).toHaveTextContent("1");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls[0]!.job.request.body).toEqual({ name: "Push", note: "mine", version: 1 });
  });

  it("follows the record read again while nothing is typed", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    view.rerender(withQueue(queue, <RecordForm record={theirs} />));
    expect(screen.getByLabelText("名称")).toHaveValue("Theirs");
    await userEvent.type(screen.getByLabelText("メモ"), "mine");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls[0]!.job.request.body).toEqual({ name: "Theirs", note: "mine", version: 2 });
  });

  it("builds the next edit on its own save's answer, so a later change elsewhere is a conflict", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "a");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.resolve({ name: "Push", note: "a", version: 2 }));
    expect(screen.getByTestId("base")).toHaveTextContent("2");
    // Read again after another device's save on top of ours: the input still shows ours.
    view.rerender(withQueue(queue, <RecordForm record={{ name: "Theirs", note: "a", version: 3 }} />));
    expect(screen.getByLabelText("名称")).toHaveValue("Push");
    await userEvent.type(screen.getByLabelText("メモ"), "b");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls[1]!.job.request.body).toEqual({ name: "Push", note: "ab", version: 2 });
  });

  it("builds on the conflict's latest record once the user takes it, before the screen reads it again", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "x");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { name: "Theirs", note: "", version: 4 } })));
    await userEvent.click(screen.getByRole("button", { name: "最新" }));
    expect(screen.getByLabelText("名称")).toHaveValue("Theirs");
    expect(screen.getByTestId("base")).toHaveTextContent("4");
    await userEvent.type(screen.getByLabelText("メモ"), "y");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls[1]!.job.request.body).toEqual({ name: "Theirs", note: "y", version: 4 });
  });

  it("builds a new edit shown over an unsent change on that change's version, not on a record read since", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "x");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(offline()));
    // Away and back: the typed input is gone, the unsent change is shown, and the record was read again.
    view.rerender(withQueue(queue, <p>別の画面</p>));
    view.rerender(withQueue(queue, <RecordForm record={theirs} />));
    expect(screen.getByLabelText("名称")).toHaveValue("Push");
    expect(screen.getByLabelText("メモ")).toHaveValue("x");
    await userEvent.type(screen.getByLabelText("メモ"), "y");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    // Queued behind the unsent one (same slot, outcome unknown), on the version that one was built on.
    const job = queue.jobs().at(-1)!;
    expect(job.request.body).toEqual({ name: "Push", note: "xy", version: 1 });
  });

  it("a second save typed while the first is in flight goes out on the first's answer", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "a");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await userEvent.type(screen.getByLabelText("メモ"), "b");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    // Built while the first had no answer yet: on the version the draft started from.
    expect(queue.jobs().at(-1)!.request.body).toEqual({ name: "Push", note: "ab", version: 1 });
    await act(async () => calls[0]!.resolve({ name: "Push", note: "a", version: 2 }));
    // The queue moves it onto the first's answer before it is sent: no conflict with itself.
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.job.request.body).toEqual({ name: "Push", note: "ab", version: 2 });
    await act(async () => calls[1]!.resolve({ name: "Push", note: "ab", version: 3 }));
    expect(screen.getByTestId("base")).toHaveTextContent("3");
  });

  it("typing after \"keep mine\" while the resent change has no answer builds on the version it was moved to", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "x");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { name: "Theirs", note: "", version: 4 } })));
    await userEvent.click(screen.getByRole("button", { name: "上書き" }));
    expect(calls[1]!.job.request.body).toEqual({ name: "Push", note: "x", version: 4 });
    // The resend has no answer yet and the record shown is still the old one.
    expect(screen.getByLabelText("メモ")).toHaveValue("x");
    await userEvent.type(screen.getByLabelText("メモ"), "y");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(queue.jobs().at(-1)!.request.body).toEqual({ name: "Push", note: "xy", version: 4 });
  });

  const conflictAt = (version: number) => new ApiError({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { name: "Theirs", note: "", version } });

  it("a conflict names the version its change was sent on", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "x");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(conflictAt(3)));
    expect(screen.getByTestId("sent")).toHaveTextContent("1");
    expect(screen.getByTestId("base")).toHaveTextContent("1");
  });

  it("a conflict names the version the queue moved its change to, not the one it was built on", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "a");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await userEvent.type(screen.getByLabelText("メモ"), "b");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.resolve({ name: "Push", note: "a", version: 2 }));
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1]!.reject(conflictAt(3)));
    expect(screen.getByTestId("sent")).toHaveTextContent("2");
  });

  it("a conflict of an edit typed over an unsent change names that change's version, while the record shown is newer", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "x");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => calls[0]!.reject(offline()));
    view.rerender(withQueue(queue, <p>別の画面</p>));
    view.rerender(withQueue(queue, <RecordForm record={theirs} />));
    await userEvent.type(screen.getByLabelText("メモ"), "y");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    queue.retry("menu:1:edit");
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1]!.reject(conflictAt(3)));
    expect(screen.getByTestId("sent")).toHaveTextContent("1");
    expect(screen.getByTestId("base")).toHaveTextContent("2");
  });

  it("lets go of the record once the input is discarded", async () => {
    const { send, calls } = scripted();
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    const view = renderWithIntl(withQueue(queue, <RecordForm record={v1} />));
    await userEvent.type(screen.getByLabelText("メモ"), "x");
    view.rerender(withQueue(queue, <RecordForm record={theirs} />));
    await userEvent.click(screen.getByRole("button", { name: "破棄" }));
    expect(screen.getByLabelText("名称")).toHaveValue("Theirs");
    await userEvent.type(screen.getByLabelText("メモ"), "y");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(calls[0]!.job.request.body).toEqual({ name: "Theirs", note: "y", version: 2 });
  });
});
