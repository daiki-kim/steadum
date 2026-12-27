// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Button, Dialog, FormSubmitBar, List, ListRow, PressFeedback, ToastProvider, useToast } from "./index";
import { afterExit, MOTION_EXIT_MS } from "./motion";
import { SaveStatus } from "./save";

/*
 * DESIGN.md Motion (DESIGN-2, DESIGN-3): what leaves stays for --motion-exit so its exit can run,
 * except under prefers-reduced-motion (M7), and what enters animates only after the user's own action (M6).
 */

/** The browser's motion preference; jsdom has no matchMedia of its own. */
function prefersReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)", media: query, addEventListener() {}, removeEventListener() {} })),
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("afterExit", () => {
  beforeEach(() => vi.useFakeTimers());

  it("runs after --motion-exit when motion is allowed", () => {
    prefersReducedMotion(false);
    const done = vi.fn();
    afterExit(done);
    vi.advanceTimersByTime(MOTION_EXIT_MS - 1);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledOnce();
  });

  it("runs at once under prefers-reduced-motion (M7)", () => {
    prefersReducedMotion(true);
    const done = vi.fn();
    afterExit(done);
    expect(done).toHaveBeenCalledOnce();
  });

  it("can be cancelled", () => {
    prefersReducedMotion(false);
    const done = vi.fn();
    afterExit(done)();
    vi.advanceTimersByTime(MOTION_EXIT_MS);
    expect(done).not.toHaveBeenCalled();
  });
});

function Harness({ initial = true }: { initial?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <>
      <Button onClick={() => setOpen(true)}>開く</Button>
      <Button onClick={() => setOpen(false)}>外から閉じる</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="食品を追加">
        本文
      </Dialog>
    </>
  );
}

describe("Dialog exit", () => {
  it("stays mounted, closed, for --motion-exit so its exit runs, then unmounts", async () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(<Harness />);
    const dialog = document.querySelector("dialog")!;
    act(() => screen.getByRole("button", { name: "外から閉じる", hidden: true }).click());
    expect(dialog.isConnected).toBe(true);
    expect(dialog.open).toBe(false);
    // While it leaves, nothing in it can be found or reached.
    expect(dialog).toHaveAttribute("aria-hidden", "true");
    expect(dialog).toHaveAttribute("inert");
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS));
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("opens again when asked during its exit, and stays open", async () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(<Harness />);
    const dialog = document.querySelector("dialog")!;
    act(() => screen.getByRole("button", { name: "外から閉じる", hidden: true }).click());
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS / 2));
    act(() => screen.getByRole("button", { name: "開く" }).click());
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS * 2));
    expect(document.querySelector("dialog")).toBe(dialog);
    expect(dialog.open).toBe(true);
    expect(dialog).not.toHaveAttribute("aria-hidden");
    expect(dialog).not.toHaveAttribute("inert");
  });

  it("unmounts at once under prefers-reduced-motion (M7)", async () => {
    prefersReducedMotion(true);
    renderWithIntl(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(document.querySelector("dialog")).toBeNull();
  });
});

describe("ListRow motion flags", () => {
  it("marks only a row the caller says the user added, and a row that is leaving", () => {
    render(
      <List>
        <ListRow title="前からある行" />
        <ListRow title="追加した行" entered />
        <ListRow title="削除する行" leaving />
      </List>,
    );
    const row = (name: string) => screen.getByText(name).closest("li")!;
    expect(row("前からある行")).not.toHaveAttribute("data-entered");
    expect(row("前からある行")).not.toHaveAttribute("data-leaving");
    expect(row("追加した行")).toHaveAttribute("data-entered");
    expect(row("削除する行")).toHaveAttribute("data-leaving");
  });
});

describe("save state fade (M6)", () => {
  it("SaveStatus fades only a state that changed after it mounted, never its first state", () => {
    const { rerender } = renderWithIntl(<SaveStatus state="saved" label="体重" />);
    const status = screen.getByRole("status");
    expect(status).not.toHaveAttribute("data-changed");
    rerender(<SaveStatus state="saving" label="体重" />);
    expect(status).toHaveAttribute("data-changed");
    rerender(<SaveStatus state="saved" label="体重" />);
    expect(status).toHaveAttribute("data-changed");
  });

  it("SaveStatus re-renders the state's glyph and text on each change, so the fade runs again", () => {
    const { rerender } = renderWithIntl(<SaveStatus state="saving" label="体重" />);
    const before = screen.getByRole("status").querySelector(".ui-save-status__glyph");
    rerender(<SaveStatus state="saved" label="体重" />);
    expect(screen.getByRole("status").querySelector(".ui-save-status__glyph")).not.toBe(before);
  });

  it("the submit bar's one-line state fades only after a change", () => {
    const { rerender } = renderWithIntl(
      <FormSubmitBar state="saving">
        <Button>保存</Button>
      </FormSubmitBar>,
    );
    const state = () => document.querySelector(".ui-submit-bar__state")!;
    expect(state()).not.toHaveAttribute("data-changed");
    rerender(
      <FormSubmitBar state="saved">
        <Button>保存</Button>
      </FormSubmitBar>,
    );
    expect(state()).toHaveAttribute("data-changed");
  });
});

function ToastHarness() {
  const toast = useToast();
  return <Button onClick={() => toast.show("保存しました")}>出す</Button>;
}

describe("Toast exit", () => {
  it("fades out for --motion-exit after its close button, then leaves", async () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    act(() => screen.getByRole("button", { name: "出す" }).click());
    const toast = screen.getByText("保存しました").closest(".ui-toast")!;
    expect(toast).not.toHaveAttribute("data-leaving");
    act(() => (toast.querySelector("button") as HTMLButtonElement).click());
    expect(toast).toHaveAttribute("data-leaving");
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS));
    expect(screen.queryByText("保存しました")).toBeNull();
  });

  it("leaves at once under prefers-reduced-motion (M7)", async () => {
    prefersReducedMotion(true);
    renderWithIntl(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "出す" }));
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByText("保存しました")).toBeNull();
  });
});

describe("PressFeedback (M8)", () => {
  it("adds one passive touchstart listener on the document so iOS Safari applies :active, and removes it", () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const { unmount } = render(<PressFeedback />);
    const calls = add.mock.calls.filter(([type]) => type === "touchstart");
    expect(calls).toHaveLength(1);
    expect(calls[0]![2]).toEqual({ passive: true });
    unmount();
    expect(remove.mock.calls.filter(([type]) => type === "touchstart")).toHaveLength(1);
  });

  it("is mounted once in the root layout, so every screen (login included) has it", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout.match(/<PressFeedback \/>/g)).toHaveLength(1);
    expect(layout).toMatch(/import \{[^}]*\bPressFeedback\b[^}]*\} from "@\/ui"/);
  });
});
