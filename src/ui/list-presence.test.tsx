// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useListPresence, type ListPresence } from "./list-presence";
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

let presence: ListPresence<Item>;

function Rows({ items }: { items: Item[] }) {
  presence = useListPresence(items, (item) => item.id);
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
    // Marked while the list still holds it (the delete was confirmed, the re-read is on its way): it starts to fade.
    expect(marked("data-leaving")).toEqual(["b"]);
    view.rerender(<Rows items={[a, c]} />);
    expect(order()).toEqual(["a", "b", "c"]);
    expect(marked("data-leaving")).toEqual(["b"]);
    act(() => vi.advanceTimersByTime(MOTION_EXIT_MS));
    expect(order()).toEqual(["a", "b", "c"]);
    act(() => vi.advanceTimersByTime(17));
    expect(order()).toEqual(["a", "c"]);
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

  it("under reduced motion, unmounts a removed row at once (M7)", () => {
    prefersReducedMotion(true);
    const view = render(<Rows items={[a, b]} />);
    act(() => presence.markRemoved("b"));
    view.rerender(<Rows items={[a]} />);
    expect(order()).toEqual(["a"]);
  });
});
