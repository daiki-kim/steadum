// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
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


/** A body that grows itself (its own state, as a list whose data lands) after the parent has closed the dialog. */
function GrowingBody({ growRef }: { growRef: { current: (() => void) | null } }) {
  const [rows, setRows] = useState(1);
  useEffect(() => {
    growRef.current = () => setRows(8);
  }, [growRef]);
  return (
    <ul>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index}>row {index}</li>
      ))}
    </ul>
  );
}

function Closable({ grow }: { grow: { current: (() => void) | null } }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen((value) => !value)}>
        toggle
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add food">
        <GrowingBody growRef={grow} />
      </Dialog>
    </>
  );
}

/**
 * jsdom lays nothing out: the dialog reports the layout height a browser would (offsetHeight), from its row count
 * (8 rows grow it). Its box on screen (getBoundingClientRect) is drawn half as tall, as under a transform, which
 * the held height must not take (FIX-41).
 */
function measureByRows() {
  const layout = (dialog: HTMLElement) => 100 + 40 * dialog.querySelectorAll("li").length;
  const offset = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this instanceof HTMLDialogElement ? layout(this) : 0;
  });
  const box = vi.spyOn(HTMLDialogElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLDialogElement) {
    const height = layout(this) / 2;
    return { x: 0, y: 0, top: 0, left: 0, right: 390, bottom: height, width: 390, height, toJSON() {} } as DOMRect;
  });
  return {
    mockRestore() {
      offset.mockRestore();
      box.mockRestore();
    },
  };
}

describe("Dialog size during its exit (FIX-40)", () => {
  it("keeps the height it had at the close while a body that re-renders itself grows mid-exit", () => {
    motionAllowed();
    vi.useFakeTimers();
    const measure = measureByRows();
    const grow = { current: null as (() => void) | null };
    renderWithIntl(<Closable grow={grow} />);
    const dialog = document.querySelector("dialog")!;
    expect(dialog.style.height).toBe("");
    act(() => screen.getByRole("button", { name: "toggle", hidden: true }).click());
    expect(dialog.open).toBe(false);
    expect(dialog.style.height).toBe("140px");
    expect(dialog.style.boxSizing).toBe("border-box");
    act(() => grow.current!());
    expect(dialog.querySelectorAll("li")).toHaveLength(8);
    expect(dialog.style.height).toBe("140px");
    measure.mockRestore();
  });

  it("lets go of the height when opened again, mid-exit, so the fresh body sizes the surface", () => {
    motionAllowed();
    vi.useFakeTimers();
    const measure = measureByRows();
    const grow = { current: null as (() => void) | null };
    renderWithIntl(<Closable grow={grow} />);
    const toggle = screen.getByRole("button", { name: "toggle", hidden: true });
    act(() => toggle.click());
    const dialog = document.querySelector("dialog")!;
    expect(dialog.style.height).toBe("140px");
    act(() => toggle.click());
    expect(dialog.open).toBe(true);
    expect(dialog.style.height).toBe("");
    expect(dialog.style.boxSizing).toBe("");
    measure.mockRestore();
  });
});
