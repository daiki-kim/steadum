// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../../tests/support/render";
import { ExercisePicker } from "./exercise-browser";
import type { Exercise } from "./model";

/**
 * `ExercisePicker` is the select mode of the catalog list that sessions and
 * templates (B-014, B-012) open to add an exercise; no screen uses it yet, so
 * it is checked here: live exercises only, search and filters, a row hands the
 * exercise to `onSelect`, and the read states.
 */

const base = { muscleTags: [] as string[], recordMode: "weighted", sideMultiplier: 1, common: true, archived: false, inUse: false, version: 1 } as const;
const items: Exercise[] = [
  { ...base, id: "a", name: "Barbell Bench Press", category: "chest", equipment: "barbell" },
  { ...base, id: "b", name: "Pull-Up", category: "back", equipment: "bodyweight", recordMode: "bodyweight" },
  { ...base, id: "c", name: "昔のカール", category: "arms", equipment: "dumbbell", common: false, archived: true },
];

function renderPicker(onSelect = vi.fn(), locale: "ja" | "en" = "ja", props: { addedIds?: string[]; hideAdded?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithIntl(
    <QueryClientProvider client={client}>
      <ExercisePicker onSelect={onSelect} {...props} />
    </QueryClientProvider>,
    { locale },
  );
  return onSelect;
}

const respond = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

beforeEach(() => {
  vi.stubGlobal("fetch", respond({ items }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ExercisePicker", () => {
  it("lists live exercises only, without the archived switch, and hands the chosen one to onSelect", async () => {
    const onSelect = renderPicker();
    const list = await screen.findByRole("list", { name: "種目一覧" });
    // Named by the exercise name alone; category, equipment and badges describe it.
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    const bench = within(list).getByRole("button", { name: "Barbell Bench Press" });
    expect(bench).toHaveAccessibleDescription("胸 · バーベル 共通");
    expect(within(list).getByRole("button", { name: "Pull-Up" })).toHaveAccessibleDescription(/^背中 · 自重 共通\s*·\s*自重$/);
    expect(screen.queryByLabelText("アーカイブ済みも表示")).toBeNull();

    await userEvent.click(within(list).getByRole("button", { name: "Pull-Up" }));
    expect(onSelect).toHaveBeenCalledWith(items[1]);
  });

  it("narrows by search and category, with an empty state that clears the filters", async () => {
    renderPicker();
    await screen.findByRole("list", { name: "種目一覧" });
    await userEvent.type(screen.getByLabelText("種目を検索"), "pull");
    expect(within(screen.getByRole("list", { name: "種目一覧" })).getAllByRole("button")).toHaveLength(1);

    await userEvent.click(screen.getByRole("radio", { name: "胸" }));
    expect(screen.getByRole("heading", { name: "条件に合う種目はありません" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "絞り込みを解除" }));
    expect(within(screen.getByRole("list", { name: "種目一覧" })).getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("radio", { name: "すべて" })).toHaveAttribute("aria-checked", "true");
  });

  it("badges exercises already added, or leaves them out with hideAdded", async () => {
    renderPicker(vi.fn(), "ja", { addedIds: ["a"] });
    const list = await screen.findByRole("list", { name: "種目一覧" });
    expect(within(list).getByRole("button", { name: "Barbell Bench Press" })).toHaveAccessibleDescription(/^胸 · バーベル 共通\s*·\s*追加済み$/);
    expect(within(list).getByRole("button", { name: "Pull-Up" })).not.toHaveAccessibleDescription(/追加済み/);
  });

  it("leaves added exercises out with hideAdded", async () => {
    renderPicker(vi.fn(), "ja", { addedIds: ["a"], hideAdded: true });
    const list = await screen.findByRole("list", { name: "種目一覧" });
    expect(within(list).getAllByRole("button").map((button) => button.getAttribute("aria-labelledby") && within(button).getByText(/./, { selector: ".ui-list-row__title" }).textContent)).toEqual(["Pull-Up"]);
  });

  it("announces the result count only once typing has paused", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPicker();
      await screen.findByRole("list", { name: "種目一覧" });
      await act(async () => vi.advanceTimersByTime(1000));
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("2 件");
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.type(screen.getByLabelText("種目を検索"), "pu");
      expect(status).toHaveTextContent("2 件");
      await act(async () => vi.advanceTimersByTime(1000));
      expect(status).toHaveTextContent("1 件");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names exercises in English when the UI is English", async () => {
    renderPicker(vi.fn(), "en");
    const list = await screen.findByRole("list", { name: "Exercises" });
    expect(within(list).getByRole("button", { name: "Barbell Bench Press" })).toBeInTheDocument();
  });

  it("shows loading, then unavailable with a retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    renderPicker();
    expect(screen.getByRole("status")).toHaveTextContent("読み込み中");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("通信できなかったため、内容を表示できませんでした。");

    vi.stubGlobal("fetch", respond({ items }));
    await userEvent.click(within(alert).getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(screen.getByRole("list", { name: "種目一覧" })).toBeInTheDocument());
  });
});
