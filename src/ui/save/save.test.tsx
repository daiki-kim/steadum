// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SAVE_STATES } from "@/client/save-state";
import { catalogs } from "@/i18n/messages";

import { renderWithIntl } from "../../../tests/support/render";
import { ConfirmDialog, ConflictNotice, PageError, SaveStatus, UnsentChanges } from "./index";

const { ja, en } = catalogs;

describe("SaveStatus", () => {
  it.each(SAVE_STATES.filter((state) => state !== "idle"))("shows %s as text, not color alone, in both languages", (state) => {
    const { unmount } = renderWithIntl(<SaveStatus state={state} label="表示名" />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("data-state", state);
    expect(status).toHaveTextContent(ja.save.state[state]);
    unmount();
    renderWithIntl(<SaveStatus state={state} label="Name" />, { locale: "en" });
    expect(screen.getByRole("status")).toHaveTextContent(en.save.state[state]);
  });

  it("has distinct text for every state", () => {
    for (const catalog of [ja, en]) {
      const texts = SAVE_STATES.map((state) => catalog.save.state[state]);
      expect(new Set(texts).size).toBe(SAVE_STATES.length);
    }
  });

  it("keeps an empty live region while idle, so the next state is announced", () => {
    renderWithIntl(<SaveStatus state="idle" label="表示名" />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("");
  });

  it("offers a retry named after the field on a network error, with the reason", async () => {
    const onRetry = vi.fn();
    renderWithIntl(<SaveStatus state="networkError" label="表示名" reason="server" onRetry={onRetry} />);
    expect(screen.getByRole("status")).toHaveTextContent(ja.save.reason.server);
    await userEvent.click(screen.getByRole("button", { name: "表示名を再試行" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("offers discard instead of retry for a refused change", () => {
    renderWithIntl(<SaveStatus state="networkError" label="表示名" reason="refused" onRetry={() => {}} onDiscard={() => {}} />);
    expect(screen.queryByRole("button", { name: "表示名を再試行" })).toBeNull();
    expect(screen.getByRole("button", { name: "表示名の変更を破棄" })).toBeInTheDocument();
  });

  it("asks for a confirmed retry when the change was first sent long ago", async () => {
    const onRetry = vi.fn();
    renderWithIntl(<SaveStatus state="networkError" label="表示名" reason="stale" onRetry={onRetry} />);
    expect(screen.getByRole("status")).toHaveTextContent(ja.save.reason.stale);
    await userEvent.click(screen.getByRole("button", { name: "表示名を確認して再試行" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("names an action that is not a save with the caller's own words, which replace the state text and the reason", async () => {
    const onRetry = vi.fn();
    renderWithIntl(<SaveStatus state="networkError" label="招待" reason="network" message="取り消せませんでした" detail="あとで試す" onRetry={onRetry} />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("data-state", "networkError");
    expect(status.querySelector(".ui-save-status__glyph")).toHaveTextContent(/^!$/);
    expect(status.querySelector(".ui-save-status__text")).toHaveTextContent(/^取り消せませんでした$/);
    expect(status.querySelector(".ui-save-status__reason")).toHaveTextContent(/^あとで試す$/);
    expect(status).not.toHaveTextContent(ja.save.state.networkError);
    await userEvent.click(screen.getByRole("button", { name: "招待を再試行" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows a caller's detail under any state, and nothing of it while idle", () => {
    const { rerender } = renderWithIntl(<SaveStatus state="saved" label="リンク" message="コピーしました" />);
    expect(screen.getByRole("status")).toHaveTextContent(/^✓コピーしました$/);
    rerender(<SaveStatus state="validationError" label="リンク" message="発行できませんでした" detail="再読み込みしてください" />);
    expect(screen.getByRole("status")).toHaveTextContent(/^!発行できませんでした再読み込みしてください$/);
    rerender(<SaveStatus state="idle" label="リンク" message="発行できませんでした" detail="再読み込みしてください" />);
    expect(screen.getByRole("status")).toHaveTextContent(/^$/);
  });

  /*
   * FIX-26: a change that waits for the connection shows one fixed phrase and Retry, nothing more (the
   * phrase already says the input is kept; a second line telling the user to retry repeated the button).
   * The mark is "!", the state symbol DESIGN.md names, not a warning sign.
   */
  it.each([
    ["ja", "表示名", "表示名を再試行"],
    ["en", "Name", "Retry Name"],
  ] as const)("shows one fixed phrase and Retry for a change waiting for the connection (%s, FIX-26)", async (locale, label, retryName) => {
    const onRetry = vi.fn();
    renderWithIntl(<SaveStatus state="networkError" label={label} reason="network" onRetry={onRetry} />, { locale });
    const status = screen.getByRole("status");
    const catalog = locale === "ja" ? ja : en;
    expect(status).toHaveTextContent(new RegExp(`^!${catalog.save.state.networkError.replace(/[()]/g, "\\$&")}${catalog.save.retry}$`));
    expect(status.querySelector(".ui-save-status__reason")).toBeNull();
    expect(status.querySelector(".ui-save-status__glyph")).toHaveAttribute("aria-hidden", "true");
    await userEvent.click(within(status).getByRole("button", { name: retryName }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("still says why an action in its own words failed for want of a connection (FIX-26)", () => {
    renderWithIntl(<SaveStatus state="networkError" label="招待" reason="network" message="取り消せませんでした" onRetry={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^!取り消せませんでした通信が回復したら再試行してください。再試行$/);
  });

  it("marks a network error with the same ! in a field and in the unsent notice (FIX-26)", () => {
    renderWithIntl(
      <>
        <SaveStatus state="networkError" label="表示名" reason="server" onRetry={() => {}} />
        <UnsentChanges items={[{ slot: "a", label: "表示名", state: "networkError" }]} onRetryAll={() => {}} />
      </>,
    );
    expect(screen.getByRole("status").querySelector(".ui-save-status__glyph")).toHaveTextContent(/^!$/);
    expect(screen.getByRole("region").querySelector(".ui-unsent__glyph")).toHaveTextContent(/^!$/);
    expect(document.body).not.toHaveTextContent("⚠");
  });

  it("shows no retry while a retry is in flight", () => {
    renderWithIntl(<SaveStatus state="retrying" label="表示名" onRetry={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("ConflictNotice", () => {
  it("offers only the latest value when there is nothing to overwrite with", () => {
    renderWithIntl(<ConflictNotice label="アーカイブ" latest="アーカイブ済み" mine="アーカイブする" onUseLatest={vi.fn()} />);
    const region = screen.getByRole("group", { name: "アーカイブはほかの操作で更新されました" });
    expect(within(region).getByRole("button", { name: "最新の値を使う" })).toBeInTheDocument();
    expect(within(region).queryByRole("button", { name: "自分の入力で上書き" })).toBeNull();
  });

  it("shows the latest value next to mine and lets the user pick", async () => {
    const onUseLatest = vi.fn();
    const onKeepMine = vi.fn();
    renderWithIntl(<ConflictNotice label="メニュー名" latest="朝食セット" mine="昼食セット" onUseLatest={onUseLatest} onKeepMine={onKeepMine} />);
    const region = screen.getByRole("group", { name: "メニュー名はほかの操作で更新されました" });
    expect(within(region).getByText("最新の値").nextSibling).toHaveTextContent("朝食セット");
    expect(within(region).getByText("あなたの入力").nextSibling).toHaveTextContent("昼食セット");
    await userEvent.click(within(region).getByRole("button", { name: "最新の値を使う" }));
    await userEvent.click(within(region).getByRole("button", { name: "自分の入力で上書き" }));
    expect(onUseLatest).toHaveBeenCalledOnce();
    expect(onKeepMine).toHaveBeenCalledOnce();
  });
});

describe("PageError", () => {
  it("is a page-level alert with a heading, separate from field errors", () => {
    renderWithIntl(<PageError kind="not_found" onDismiss={() => {}} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("ui-page-error");
    expect(alert).not.toHaveClass("ui-field__error");
    expect(within(alert).getByRole("heading", { name: "保存できませんでした" })).toBeInTheDocument();
    expect(alert).toHaveTextContent(ja.save.pageError.not_found);
    expect(within(alert).getByRole("button", { name: "破棄" })).toBeInTheDocument();
  });
});

describe("PageError for an already-saved create", () => {
  it("says the earlier input was saved", () => {
    renderWithIntl(<PageError kind="already_saved" />);
    expect(screen.getByRole("alert")).toHaveTextContent(ja.save.pageError.already_saved);
  });
});

describe("UnsentChanges", () => {
  it("renders nothing when everything is sent", () => {
    const { container } = renderWithIntl(<UnsentChanges items={[]} onRetryAll={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists each unsent change with its state as text and retries them all", async () => {
    const onRetryAll = vi.fn();
    renderWithIntl(
      <UnsentChanges
        items={[
          { slot: "a", label: "表示名", state: "networkError" },
          { slot: "b", label: "体重", state: "conflict" },
        ]}
        onRetryAll={onRetryAll}
      />,
    );
    const region = screen.getByRole("region", { name: "未送信の変更が 2 件あります" });
    const items = within(region).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("表示名");
    expect(items[0]).toHaveTextContent(ja.save.state.networkError);
    expect(items[1]).toHaveTextContent(ja.save.unsent.attention.choice);
    await userEvent.click(within(region).getByRole("button", { name: "すべて再試行" }));
    expect(onRetryAll).toHaveBeenCalledOnce();
  });

  it("says automatic resend only for changes that are waiting for the network, and links the others to their screen", () => {
    renderWithIntl(<UnsentChanges items={[{ slot: "b", label: "体重", state: "conflict", href: "/progress" }]} onRetryAll={() => {}} />);
    const region = screen.getByRole("region", { name: "未送信の変更が 1 件あります" });
    expect(region).not.toHaveTextContent(ja.save.unsent.autoResend);
    expect(region).toHaveTextContent(ja.save.unsent.needsChoice);
    expect(within(region).getByRole("link", { name: "体重を確認する" })).toHaveAttribute("href", "/progress");
    expect(within(region).queryByRole("button", { name: "すべて再試行" })).toBeNull();
  });

  it.each([
    ["stale", "時間が経っているため自動では再試行しません"],
    ["refused", "保存できませんでした(画面で内容を確認してください)"],
  ] as const)("does not promise a resend for a %s change and links its screen", (attention, text) => {
    renderWithIntl(<UnsentChanges items={[{ slot: "a", label: "表示名", state: "networkError", attention, href: "/settings" }]} onRetryAll={() => {}} />);
    const region = screen.getByRole("region");
    expect(region).not.toHaveTextContent(ja.save.unsent.autoResend);
    expect(region).toHaveTextContent(ja.save.unsent.needsChoice);
    expect(within(region).getByRole("listitem")).toHaveTextContent(text);
    expect(within(region).getByRole("link", { name: "表示名を確認する" })).toHaveAttribute("href", "/settings");
    expect(within(region).queryByRole("button", { name: "すべて再試行" })).toBeNull();
  });

  it("promises the automatic resend for network failures", () => {
    renderWithIntl(<UnsentChanges items={[{ slot: "a", label: "表示名", state: "networkError" }]} onRetryAll={() => {}} />);
    expect(screen.getByRole("region")).toHaveTextContent(ja.save.unsent.autoResend);
    expect(screen.getByRole("region")).not.toHaveTextContent(ja.save.unsent.needsChoice);
  });

  it("uses the plural form in English", () => {
    renderWithIntl(<UnsentChanges items={[{ slot: "a", label: "Name", state: "networkError" }]} onRetryAll={() => {}} />, { locale: "en" });
    expect(screen.getByRole("region", { name: "1 unsent change" })).toBeInTheDocument();
  });
});

describe("save copy (FIX-26)", () => {
  // The field's button, the notice's button and the notice's promise all say the same verb.
  it("speaks of sending a change again with one verb: 再試行 / retry, never 再送 / resend, in every catalog", () => {
    const words = (value: unknown): string[] => (typeof value === "string" ? [value] : Object.values(value as object).flatMap(words));
    // Every namespace: the session's finish block and the meal log's hint sit next to the rows' Retry.
    expect(words(ja).length).toBeGreaterThan(words(ja.save).length);
    expect(words(ja).filter((text) => text.includes("再送"))).toEqual([]);
    expect(words(en).filter((text) => /resen[dt]/i.test(text))).toEqual([]);
    expect([ja.save.retry, ja.save.unsent.retryAll, ja.save.retryStale, ja.save.unsent.autoResend].every((text) => text.includes("再試行"))).toBe(true);
    expect([en.save.retry, en.save.unsent.retryAll, en.save.retryStale, en.save.unsent.autoResend].every((text) => /retr(y|ied)/i.test(text))).toBe(true);
    // The named retry buttons hold their visible text verbatim (WCAG 2.5.3).
    for (const catalog of [ja, en]) {
      expect(catalog.save.retryStaleField.replace("{field}", "X")).toContain(catalog.save.retryStale);
      expect(catalog.save.retryField.replace("{field}", "X")).toContain(catalog.save.retry);
    }
  });
});

describe("ConfirmDialog", () => {
  it("asks before a destructive action and cancels without running it", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    renderWithIntl(<ConfirmDialog open title="記録を削除しますか" description="元に戻せません" confirmLabel="削除する" onConfirm={onConfirm} onCancel={onCancel} />);
    const dialog = screen.getByRole("dialog", { name: "記録を削除しますか" });
    await userEvent.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "削除する" }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("confirms in danger red by default and in the primary look when its tone says so (FIX-32)", () => {
    const { unmount } = renderWithIntl(<ConfirmDialog open title="削除しますか" confirmLabel="削除する" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole("button", { name: "削除する" })).toHaveClass("ui-button--danger");
    unmount();
    renderWithIntl(<ConfirmDialog open title="達成しますか" confirmLabel="達成として終了" tone="primary" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const confirm = screen.getByRole("button", { name: "達成として終了" });
    expect(confirm).toHaveClass("ui-button--primary");
    expect(confirm).not.toHaveClass("ui-button--danger");
    expect(screen.getByRole("button", { name: "キャンセル" })).toHaveClass("ui-button--secondary");
  });
});

describe("save styles", () => {
  // jsdom gives import.meta.url a non-file scheme, so the stylesheet is read from the repository root.
  const css = readFileSync(path.join(process.cwd(), "src/ui/save/save.css"), "utf8");

  it.each([".ui-save-status__action", ".ui-unsent__action"])("%s is at least one tap target tall", (selector) => {
    const rule = new RegExp(`${selector.replace(/[.]/g, "\\.")}[^{]*\\{([^}]*)\\}`).exec(css);
    expect(rule?.[1]).toMatch(/min-height:\s*var\(--tap-target\)/);
  });

  it("never removes the focus outline", () => {
    expect(css).not.toMatch(/outline:\s*(none|0)/);
  });
});
