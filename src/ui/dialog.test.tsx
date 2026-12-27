// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Dialog } from "./dialog";

/*
 * FIX-15: the Dialog keeps the content it had while open for its exit without a state update during
 * render, so it runs once per parent render while open. Dialog calls useTranslations("ui") once per
 * run, which counts its runs.
 */
const runs = vi.hoisted(() => ({ count: 0 }));
vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  return {
    ...actual,
    useTranslations: ((namespace?: string) => {
      if (namespace === "ui") runs.count += 1;
      return actual.useTranslations(namespace as never);
    }) as typeof actual.useTranslations,
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function motionAllowed() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })),
  );
}

/** A parent that re-renders on each tick and hands the dialog a new body element every time. */
function Ticking() {
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setTick((value) => value + 1)}>
        tick
      </button>
      <button type="button" onClick={() => setOpen(false)}>
        shut
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`title ${open ? tick : "cleared"}`} description={open ? `about ${tick}` : undefined}>
        {open ? <p>body {tick}</p> : null}
      </Dialog>
    </>
  );
}

describe("Dialog renders", () => {
  it("runs once per parent render while open, though the parent passes a new body each time", () => {
    renderWithIntl(<Ticking />);
    const tick = screen.getByRole("button", { name: "tick", hidden: true });
    runs.count = 0;
    for (let i = 1; i <= 3; i++) act(() => tick.click());
    expect(runs.count).toBe(3);
    expect(screen.getByRole("dialog")).toHaveTextContent("body 3");
    expect(screen.getByRole("dialog")).toHaveTextContent("title 3");
  });

  it("still draws the last open title and body while it leaves", () => {
    motionAllowed();
    vi.useFakeTimers();
    renderWithIntl(<Ticking />);
    act(() => screen.getByRole("button", { name: "tick", hidden: true }).click());
    act(() => screen.getByRole("button", { name: "shut", hidden: true }).click());
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(false);
    expect(dialog.querySelector(".ui-dialog__title")).toHaveTextContent("title 1");
    expect(dialog.querySelector(".ui-dialog__description")).toHaveTextContent("about 1");
    expect(dialog.querySelector(".ui-dialog__body")).toHaveTextContent("body 1");
  });
});
