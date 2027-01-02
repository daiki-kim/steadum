// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Button, Dialog, FormSubmitBar, List, ListRow, PressFeedback, ToastProvider, useToast } from "./index";
import { afterExit, MOMENTS, MOTION_EXIT_MS, useDialogPresence } from "./motion";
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

  it("with no surface, runs after --motion-exit plus one frame", () => {
    prefersReducedMotion(false);
    const done = vi.fn();
    afterExit(done);
    vi.advanceTimersByTime(MOTION_EXIT_MS);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(17);
    expect(done).toHaveBeenCalledOnce();
  });

  it("runs when the surface's own transition ends (not a child's), once, and not again on the fallback", () => {
    prefersReducedMotion(false);
    const surface = document.createElement("div");
    const child = surface.appendChild(document.createElement("span"));
    const done = vi.fn();
    afterExit(done, surface);
    child.dispatchEvent(new Event("transitionend", { bubbles: true }));
    expect(done).not.toHaveBeenCalled();
    surface.dispatchEvent(new Event("transitionend", { bubbles: true }));
    surface.dispatchEvent(new Event("animationend", { bubbles: true }));
    vi.advanceTimersByTime(MOTION_EXIT_MS + 17);
    expect(done).toHaveBeenCalledOnce();
  });

  it("falls back to the timer when the surface reports no end", () => {
    prefersReducedMotion(false);
    const done = vi.fn();
    afterExit(done, document.createElement("div"));
    vi.advanceTimersByTime(MOTION_EXIT_MS + 17);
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
    const surface = document.createElement("div");
    afterExit(done, surface)();
    surface.dispatchEvent(new Event("transitionend"));
    vi.advanceTimersByTime(MOTION_EXIT_MS + 17);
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

function Steps() {
  const [step, setStep] = useState(1);
  return (
    <>
      <p>手順 {step}</p>
      <Button onClick={() => setStep(2)}>次へ</Button>
    </>
  );
}

/** A dialog whose body has its own state (a picker's step). */
function StepHarness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Button onClick={() => setOpen(true)}>開く</Button>
      <Button onClick={() => setOpen(false)}>外から閉じる</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="選ぶ">
        <Steps />
      </Dialog>
    </>
  );
}

/** A caller that clears the body and title when it closes (`{editing ? … : null}`). */
function ClearingHarness() {
  const [editing, setEditing] = useState<string | null>("訂正の入力");
  return (
    <>
      <Button onClick={() => setEditing(null)}>外から閉じる</Button>
      <Dialog open={editing !== null} onClose={() => setEditing(null)} title={editing ? "記録を訂正" : ""}>
        {editing ? <p>{editing}</p> : null}
      </Dialog>
    </>
  );
}

/** A caller that unmounts its dialog with its state, kept mounted for the exit by useDialogPresence. */
function PresenceHarness({ onExited }: { onExited: () => void }) {
  const [adding, setAdding] = useState<{ key: number } | null>({ key: 1 });
  const presence = useDialogPresence(adding);
  return (
    <>
      <Button onClick={() => setAdding({ key: 2 })}>開く</Button>
      <p data-testid="adding">{adding ? "追加中" : "なし"}</p>
      {presence.shown ? (
        <Dialog
          key={presence.shown.key}
          open={presence.open}
          onExited={() => {
            onExited();
            presence.onExited();
          }}
          onClose={() => setAdding(null)}
          title={`追加 ${presence.shown.key}`}
        >
          本文
        </Dialog>
      ) : null}
    </>
  );
}

describe("useDialogPresence", () => {
  it("keeps a dialog whose value was cleared mounted until its exit ends, then drops it", () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    const onExited = vi.fn();
    renderWithIntl(<PresenceHarness onExited={onExited} />);
    const dialog = document.querySelector("dialog")!;
    act(() => screen.getByRole("button", { name: "閉じる" }).click());
    expect(screen.getByTestId("adding")).toHaveTextContent("なし");
    expect(dialog.isConnected).toBe(true);
    expect(dialog.open).toBe(false);
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS + 17));
    expect(onExited).toHaveBeenCalledOnce();
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("opens a new value at once, even while the last one is leaving", () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(<PresenceHarness onExited={() => {}} />);
    act(() => screen.getByRole("button", { name: "閉じる" }).click());
    act(() => screen.getByRole("button", { name: "開く" }).click());
    const dialog = screen.getByRole("dialog", { name: "追加 2" }) as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS + 17 * 2));
    expect(screen.getByRole("dialog", { name: "追加 2" })).toBe(dialog);
  });

  it("drops it at once under prefers-reduced-motion (M7)", async () => {
    prefersReducedMotion(true);
    renderWithIntl(<PresenceHarness onExited={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(document.querySelector("dialog")).toBeNull();
  });
});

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
    // No transitionend in jsdom: the fallback, --motion-exit plus one frame.
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS));
    expect(dialog.isConnected).toBe(true);
    act(() => vi.advanceTimersByTime(17));
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("unmounts as soon as its own exit transition ends", () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(<Harness />);
    const dialog = document.querySelector("dialog")!;
    act(() => screen.getByRole("button", { name: "外から閉じる", hidden: true }).click());
    act(() => {
      dialog.dispatchEvent(new Event("transitionend", { bubbles: true }));
    });
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("keeps drawing the title and body it had while it leaves, though the caller cleared them", () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(<ClearingHarness />);
    const dialog = document.querySelector("dialog")!;
    act(() => screen.getByRole("button", { name: "外から閉じる", hidden: true }).click());
    expect(dialog.isConnected).toBe(true);
    expect(dialog.querySelector(".ui-dialog__title")).toHaveTextContent("記録を訂正");
    expect(dialog.querySelector(".ui-dialog__body")).toHaveTextContent("訂正の入力");
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS + 17));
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

  it("opened again mid-exit, starts a fresh body: no state is kept from the last opening", () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(<StepHarness />);
    act(() => screen.getByRole("button", { name: "次へ" }).click());
    expect(screen.getByText("手順 2")).toBeInTheDocument();
    act(() => screen.getByRole("button", { name: "外から閉じる", hidden: true }).click());
    act(() => screen.getByRole("button", { name: "開く" }).click());
    expect(screen.getByText("手順 1")).toBeInTheDocument();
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
      <FormSubmitBar status={{ state: "saving", label: "食品" }}>
        <Button>保存</Button>
      </FormSubmitBar>,
    );
    const state = () => document.querySelector(".ui-submit-bar__state")!;
    expect(state()).not.toHaveAttribute("data-changed");
    rerender(
      <FormSubmitBar status={{ state: "saved", label: "食品" }}>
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
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS + 17));
    expect(screen.queryByText("保存しました")).toBeNull();
  });

  it("leaves as soon as its own fade ends, not a child's, without waiting for the fallback", () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    renderWithIntl(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    act(() => screen.getByRole("button", { name: "出す" }).click());
    const toast = screen.getByText("保存しました").closest(".ui-toast")!;
    const close = toast.querySelector("button") as HTMLButtonElement;
    act(() => close.click());
    // A transition inside the toast (the close button's press feedback) bubbles up: not its exit.
    act(() => {
      close.dispatchEvent(new Event("transitionend", { bubbles: true }));
    });
    expect(screen.getByText("保存しました")).toBeInTheDocument();
    act(() => {
      toast.dispatchEvent(new Event("transitionend", { bubbles: true }));
    });
    expect(screen.queryByText("保存しました")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels the exit of a toast still leaving when the provider unmounts, and a second dismiss starts no second exit", () => {
    prefersReducedMotion(false);
    vi.useFakeTimers();
    const { unmount } = renderWithIntl(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    act(() => screen.getByRole("button", { name: "出す" }).click());
    const close = screen.getByText("保存しました").closest(".ui-toast")!.querySelector("button") as HTMLButtonElement;
    act(() => close.click());
    act(() => close.click());
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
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

describe("MOMENTS", () => {
  // DESIGN.md Motion > Moments: the expressive tier's allow-list (the style contract reads it against DESIGN.md).
  it("lists the four moments (E4 first-record since MOTION-3), and cannot be extended at run time", () => {
    expect([...MOMENTS]).toEqual(["intro-step", "intro-payoff", "first-record", "first-records-complete"]);
    expect(Object.isFrozen(MOMENTS)).toBe(true);
    expect(() => (MOMENTS as unknown as string[]).push("goal-reached")).toThrow(TypeError);
  });
});
