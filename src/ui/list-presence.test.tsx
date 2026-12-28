// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { useEffect, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MARK_HOLD_MS, useListPresence, type ListPresence } from "./list-presence";
import { MOTION_EXIT_MS } from "./motion";

/*
 * DESIGN.md Motion, list insert and remove (DESIGN-4): only a row the user added in this tab enters, only a row
 * they removed fades out before it unmounts (M6), and under reduced motion a removed row leaves at once (M7).
 */

type Item = { id: string; label: string };

function prefersReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)", media: query, addEventListener() {}, removeEventListener() {} })),
  );
}

/** The hook of the last render, for the test to act as the user. */
const handle: { current: ListPresence<Item> | null } = { current: null };
const presence = {
  markAdded: (key: string) => handle.current!.markAdded(key),
  markRemoved: (key: string) => handle.current!.markRemoved(key),
};

/** The rows of every commit, in order (what reached the screen, frame by frame). */
const commits: string[][] = [];

function Rows({ items }: { items: Item[] }) {
  const presence = useListPresence(items, (item) => item.id);
  useEffect(() => {
    handle.current = presence;
  });
  useLayoutEffect(() => {
    commits.push(presence.rows.map(({ key, index }) => `${key}@${index}`));
  });
  return (
    <ul>
      {presence.rows.map(({ key, item, entered, leaving }) => (
        <li key={key} data-testid={key} data-entered={entered ? "" : undefined} data-leaving={leaving ? "" : undefined}>
          {item.label}
        </li>
      ))}
    </ul>
  );
}

const a = { id: "a", label: "A" };
const b = { id: "b", label: "B" };
const c = { id: "c", label: "C" };
const order = () => screen.getAllByRole("listitem").map((row) => row.dataset.testid);
const marked = (attribute: "data-entered" | "data-leaving") =>
  screen
    .getAllByRole("listitem")
    .filter((row) => row.hasAttribute(attribute))
    .map((row) => row.dataset.testid);

beforeEach(() => {
  commits.length = 0;
  vi.useFakeTimers();
  prefersReducedMotion(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useListPresence", () => {
  it("marks nothing on first render", () => {
    render(<Rows items={[a, b]} />);
    expect(order()).toEqual(["a", "b"]);
    expect(marked("data-entered")).toEqual([]);
    expect(marked("data-leaving")).toEqual([]);
  });

  it("enters only the row the user added; a row a re-read brings does not", () => {
    const view = render(<Rows items={[a]} />);
    act(() => presence.markAdded("b"));
    view.rerender(<Rows items={[a, b, c]} />);
    expect(order()).toEqual(["a", "b", "c"]);
    expect(marked("data-entered")).toEqual(["b"]);
  });

  it("keeps a row the user removed where it was, leaving, until its exit has run; then unmounts it", () => {
    const view = render(<Rows items={[a, b, c]} />);
    act(() => presence.markRemoved("b"));
    // The delete was confirmed and the re-read is on its way: the list still holds it, so it is still shown as it is.
    expect(marked("data-leaving")).toEqual([]);
    view.rerender(<Rows items={[a, c]} />);
    expect(order()).toEqual(["a", "b", "c"]);
    expect(marked("data-leaving")).toEqual(["b"]);
    // It keeps the place it had; the rows after it keep their own.
    expect(commits.at(-1)).toEqual(["a@0", "b@1", "c@1"]);
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS));
    expect(order()).toEqual(["a", "b", "c"]);
    act(() => vi.advanceTimersByTime(17));
    expect(order()).toEqual(["a", "c"]);
  });

  it("takes a new array of the same rows as no change (a form draft rebuilt each render)", () => {
    const view = render(<Rows items={[a, b]} />);
    view.rerender(<Rows items={[{ ...a }, { ...b }]} />);
    expect(order()).toEqual(["a", "b"]);
    expect(marked("data-entered")).toEqual([]);
    expect(marked("data-leaving")).toEqual([]);
  });

  it("keeps a removed row as it was shown when the user removed it", () => {
    const view = render(<Rows items={[a, b]} />);
    act(() => presence.markRemoved("b"));
    view.rerender(<Rows items={[a]} />);
    expect(screen.getByTestId("b").textContent).toBe("B");
  });

  it("drops a row the user did not remove at once (another device, a re-read)", () => {
    const view = render(<Rows items={[a, b]} />);
    view.rerender(<Rows items={[a]} />);
    expect(order()).toEqual(["a"]);
  });

  it("keeps a removal made in the same update as the list change (a local list)", () => {
    const view = render(<Rows items={[a, b]} />);
    act(() => {
      presence.markRemoved("a");
      view.rerender(<Rows items={[b]} />);
    });
    expect(order()).toEqual(["a", "b"]);
    expect(marked("data-leaving")).toEqual(["a"]);
  });

  it("lets go of the entered mark once the row has shown, so a later move does not enter it again", () => {
    const view = render(<Rows items={[a]} />);
    act(() => presence.markAdded("b"));
    // Not shown yet (the re-read is slow): the mark waits for it.
    act(() => vi.advanceTimersByTime(5000));
    view.rerender(<Rows items={[a, b]} />);
    expect(marked("data-entered")).toEqual(["b"]);
    act(() => vi.advanceTimersByTime(1000));
    expect(marked("data-entered")).toEqual([]);
    view.rerender(<Rows items={[b, a]} />);
    expect(marked("data-entered")).toEqual([]);
  });

  it("brings a removed row back as itself when it is added again before its exit ends", () => {
    const view = render(<Rows items={[a, b]} />);
    act(() => presence.markRemoved("b"));
    view.rerender(<Rows items={[a]} />);
    act(() => presence.markAdded("b"));
    view.rerender(<Rows items={[a, b]} />);
    expect(order()).toEqual(["a", "b"]);
    expect(marked("data-leaving")).toEqual([]);
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS + 17));
    expect(order()).toEqual(["a", "b"]);
  });

  it("under reduced motion, unmounts a removed row in the same commit the list drops it (M7: no blank gap)", () => {
    prefersReducedMotion(true);
    const view = render(<Rows items={[a, b]} />);
    act(() => presence.markRemoved("b"));
    commits.length = 0;
    view.rerender(<Rows items={[a]} />);
    expect(order()).toEqual(["a"]);
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.every((rows) => rows.join() === "a@0")).toBe(true);
  });

  it("leaves a removed row shown when the re-read after the delete fails, and lets go of the mark after MARK_HOLD_MS", () => {
    const view = render(<Rows items={[a, b]} />);
    act(() => presence.markRemoved("b"));
    // The re-read failed: the list still holds the row, so it stays shown, never an invisible row.
    act(() => vi.advanceTimersByTime(MARK_HOLD_MS - 1));
    expect(order()).toEqual(["a", "b"]);
    expect(marked("data-leaving")).toEqual([]);
    act(() => vi.advanceTimersByTime(1));
    // Later another device deletes it: a re-read drops it, and it leaves at once, unmarked (M6).
    view.rerender(<Rows items={[a]} />);
    expect(order()).toEqual(["a"]);
  });

  it("lets go of each mark MARK_HOLD_MS after it was made, even when another mark comes in the meantime", () => {
    const view = render(<Rows items={[a, b]} />);
    act(() => presence.markRemoved("b"));
    act(() => vi.advanceTimersByTime(MARK_HOLD_MS / 2));
    // A second mark halfway through must not push the first one's deadline back.
    act(() => presence.markAdded("c"));
    act(() => vi.advanceTimersByTime(MARK_HOLD_MS / 2 - 1));
    act(() => vi.advanceTimersByTime(1));
    // b's mark is gone at exactly MARK_HOLD_MS: a re-read that now drops b drops it at once, unmarked.
    view.rerender(<Rows items={[a]} />);
    expect(order()).toEqual(["a"]);
    // c's mark still waits (made MARK_HOLD_MS / 2 ago): it enters when it shows.
    view.rerender(<Rows items={[a, c]} />);
    expect(marked("data-entered")).toEqual(["c"]);
  });

  it("holds a mark until exactly MARK_HOLD_MS, not before", () => {
    const view = render(<Rows items={[a, b]} />);
    act(() => presence.markRemoved("b"));
    act(() => vi.advanceTimersByTime(MARK_HOLD_MS / 2));
    act(() => presence.markAdded("c"));
    act(() => vi.advanceTimersByTime(MARK_HOLD_MS / 2 - 1));
    view.rerender(<Rows items={[a]} />);
    expect(marked("data-leaving")).toEqual(["b"]);
  });

  it("lets go of an added mark whose row never shows, so a later re-read does not enter it", () => {
    const view = render(<Rows items={[a]} />);
    act(() => presence.markAdded("b"));
    act(() => vi.advanceTimersByTime(MARK_HOLD_MS));
    view.rerender(<Rows items={[a, b]} />);
    expect(marked("data-entered")).toEqual([]);
  });
});
