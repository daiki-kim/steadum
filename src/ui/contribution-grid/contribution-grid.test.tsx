// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ContributionLevel } from "@/shared/contributions";

import { ContributionGrid } from "./contribution-grid";

/**
 * MOTION-2: the shared grid's own state, read from its attributes (jsdom runs no CSS; the motion itself is
 * checked in a real browser in tests/e2e/motion.spec.ts and tests/e2e/heatmap/today-change.spec.ts): the today
 * ring, the change marker on today's square (only for the user's own change, GAP-19), the cascade modifier, the
 * fit-to-width mode and the Pulse line under it.
 */

const TODAY = "2026-12-31"; // Thursday

function motion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)", media: query, addEventListener() {}, removeEventListener() {} })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const levels = (today: ContributionLevel) => (date: string): ContributionLevel => (date === TODAY ? today : 0);
const marks = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".ui-grid__mark")];
const todayMark = (root: HTMLElement) => root.querySelector<HTMLElement>(`[data-date="${TODAY}"] .ui-grid__mark, .ui-grid__mark[data-date="${TODAY}"]`)!;

describe("ContributionGrid", () => {
  it("rings today's square, and only today's", () => {
    motion(false);
    const { container } = render(<ContributionGrid today={TODAY} levelOf={levels(0)} />);
    const ringed = marks(container).filter((mark) => mark.hasAttribute("data-today"));
    expect(ringed).toHaveLength(1);
    expect(ringed[0]!.dataset.date).toBe(TODAY);
    expect(marks(container)).toHaveLength(52 * 7 + 5);
  });

  it("marks no change on today's square when it mounts at level 2, and marks one after a later change", () => {
    motion(false);
    const { container, rerender } = render(<ContributionGrid today={TODAY} levelOf={levels(2)} ownChange />);
    expect(todayMark(container).dataset.level).toBe("2");
    expect(todayMark(container).hasAttribute("data-changed")).toBe(false);
    rerender(<ContributionGrid today={TODAY} levelOf={levels(3)} ownChange />);
    expect(todayMark(container).dataset.level).toBe("3");
    expect(todayMark(container).hasAttribute("data-changed")).toBe(true);
    // Only today's square changes; the others never carry the marker.
    expect(marks(container).filter((mark) => mark.hasAttribute("data-changed"))).toHaveLength(1);
  });

  it("marks a level change only when it is the user's own: a re-fetch switches at once, the next own change fades", () => {
    motion(false);
    const { container, rerender } = render(<ContributionGrid today={TODAY} levelOf={levels(1)} ownChange={false} />);
    // A re-fetch (another device) brings level 2: the shade switches with no marker, so nothing transitions.
    rerender(<ContributionGrid today={TODAY} levelOf={levels(2)} ownChange={false} />);
    expect(todayMark(container).dataset.level).toBe("2");
    expect(todayMark(container).hasAttribute("data-changed")).toBe(false);
    // The user's own save brings level 3: the square fades.
    rerender(<ContributionGrid today={TODAY} levelOf={levels(3)} ownChange />);
    expect(todayMark(container).hasAttribute("data-changed")).toBe(true);
    // A render with the same level keeps it (the fade is still running), whatever the flag says now.
    rerender(<ContributionGrid today={TODAY} levelOf={levels(3)} ownChange={false} />);
    expect(todayMark(container).hasAttribute("data-changed")).toBe(true);
    // A later re-fetch changing the level drops the marker in the same render, so that switch does not fade.
    rerender(<ContributionGrid today={TODAY} levelOf={levels(4)} ownChange={false} />);
    expect(todayMark(container).dataset.level).toBe("4");
    expect(todayMark(container).hasAttribute("data-changed")).toBe(false);
  });

  it("without ownChange (the default), a level change shows no marker: a new caller never fades on a re-fetch", () => {
    motion(false);
    const { container, rerender } = render(<ContributionGrid today={TODAY} levelOf={levels(1)} />);
    rerender(<ContributionGrid today={TODAY} levelOf={levels(2)} />);
    expect(todayMark(container).dataset.level).toBe("2");
    expect(todayMark(container).hasAttribute("data-changed")).toBe(false);
  });

  it("does not count a new day as a change of today's square", () => {
    motion(false);
    const { container, rerender } = render(<ContributionGrid today="2026-12-30" levelOf={() => 2} ownChange />);
    rerender(<ContributionGrid today={TODAY} levelOf={levels(0)} ownChange />);
    expect(todayMark(container).hasAttribute("data-changed")).toBe(false);
  });

  it("marks no change under reduced motion: nothing moves", () => {
    motion(true);
    const { container, rerender } = render(<ContributionGrid today={TODAY} levelOf={levels(2)} ownChange />);
    rerender(<ContributionGrid today={TODAY} levelOf={levels(3)} ownChange />);
    expect(todayMark(container).dataset.level).toBe("3");
    expect(todayMark(container).hasAttribute("data-changed")).toBe(false);
  });

  it("without play, renders at rest: no cascade modifier and no column delays", () => {
    motion(false);
    const { container } = render(<ContributionGrid today={TODAY} levelOf={levels(0)} />);
    const grid = container.querySelector(".ui-grid")!;
    expect(grid.classList.contains("ui-grid--cascade")).toBe(false);
    expect(marks(container).some((mark) => mark.getAttribute("style"))).toBe(false);
  });

  it("with play, cascades the columns: each square carries its column, the grid the last column's index", () => {
    motion(false);
    const { container } = render(<ContributionGrid today={TODAY} weeks={5} levelOf={levels(0)} play />);
    const grid = container.querySelector<HTMLElement>(".ui-grid")!;
    expect(grid.classList.contains("ui-grid--cascade")).toBe(true);
    expect(grid.style.getPropertyValue("--ui-grid-span")).toBe("4");
    const columns = marks(container).map((mark) => mark.style.getPropertyValue("--ui-grid-col"));
    expect(new Set(columns)).toEqual(new Set(["0", "1", "2", "3", "4"]));
    expect(todayMark(container).style.getPropertyValue("--ui-grid-col")).toBe("4");
  });

  it("with play under reduced motion, renders the final state: no cascade", () => {
    motion(true);
    const { container } = render(<ContributionGrid today={TODAY} weeks={5} levelOf={levels(0)} play />);
    expect(container.querySelector(".ui-grid")!.classList.contains("ui-grid--cascade")).toBe(false);
  });

  it("gives the rows and cells grid roles only when the grid itself is an ARIA grid", () => {
    motion(false);
    const plain = render(<ContributionGrid today={TODAY} weeks={4} levelOf={levels(0)} aria-hidden="true" />);
    expect(plain.container.querySelector("[role]")).toBeNull();
    plain.unmount();
    const aria = render(<ContributionGrid today={TODAY} weeks={4} levelOf={levels(0)} role="grid" aria-label="map" />);
    expect(aria.container.querySelectorAll('[role="row"]')).toHaveLength(7);
    expect(aria.container.querySelectorAll('[role="gridcell"]')).toHaveLength(28);
  });

  it("wraps each square with renderCell, and adds a consumer's hook classes to rows and cells", () => {
    motion(false);
    const { container } = render(
      <ContributionGrid
        today={TODAY}
        weeks={4}
        levelOf={levels(1)}
        rowClassName="x-row"
        cellClassName="x-cell"
        renderCell={(cell, mark) => (
          <a href={`/d/${cell.date}`} data-date={cell.date}>
            {mark}
          </a>
        )}
      />,
    );
    expect(container.querySelectorAll(".ui-grid__row.x-row")).toHaveLength(7);
    expect(container.querySelectorAll(".ui-grid__cell.x-cell")).toHaveLength(28);
    expect(container.querySelector(`a[data-date="${TODAY}"] > .ui-grid__mark`)!.getAttribute("data-level")).toBe("1");
  });
});

describe("ContributionGrid in fit-to-width mode", () => {
  function sized(width: number) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          this.callback([{ target, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
        disconnect() {}
        unobserve() {}
      },
    );
  }

  it.each([
    [326, 23],
    [435, 31],
  ])("fills %ipx with %i weeks, today's the last column", (width, weeks) => {
    motion(false);
    sized(width);
    const { container } = render(<ContributionGrid today={TODAY} weeks="fit" levelOf={levels(0)} />);
    const rows = container.querySelectorAll(".ui-grid__row");
    expect(rows).toHaveLength(7);
    for (const row of rows) expect(row.children).toHaveLength(weeks);
    expect(rows[4]!.children[weeks - 1]!.querySelector(".ui-grid__mark")!.getAttribute("data-date")).toBe(TODAY);
  });

  it("before it has measured, renders its box alone, marked for the Pulse line's row (its height is reserved in CSS)", () => {
    motion(false);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const withLine = render(<ContributionGrid today={TODAY} weeks="fit" levelOf={levels(0)} pulse />);
    const box = withLine.container.querySelector<HTMLElement>(".ui-grid-fit")!;
    expect(box.children).toHaveLength(0);
    expect(box.hasAttribute("data-pulse")).toBe(true);
    expect(box.style.getPropertyValue("--ui-grid-pitch")).toBe("14px");
    withLine.unmount();
    const without = render(<ContributionGrid today={TODAY} weeks="fit" levelOf={levels(0)} />);
    expect(without.container.querySelector(".ui-grid-fit")!.hasAttribute("data-pulse")).toBe(false);
  });

  it("draws a map-aligned Pulse line: the grid's width, its peak over today's column centre", () => {
    motion(false);
    sized(326);
    const { container } = render(<ContributionGrid today={TODAY} weeks="fit" levelOf={levels(0)} pulse />);
    const svg = container.querySelector<SVGSVGElement>("svg.ui-pulse")!;
    expect(svg.getAttribute("width")).toBe(String(23 * 14 - 3));
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.querySelector("path")!.getAttribute("d")).toBe(`M0 13 H${22 * 14 + 5.5 - 8} L${22 * 14 + 5.5} 2 L${22 * 14 + 5.5 + 8} 13 H${22 * 14 + 5.5 + 8}`);
    // The right foot runs 2.5px past the grid (the svg draws it: overflow visible), never back over the peak.
    expect(svg.hasAttribute("data-play")).toBe(false);
  });

  it.each([
    // Sunday: today alone in the last column, at the top; Saturday: the last column full, today at the bottom.
    ["2026-12-27", 0],
    ["2027-01-02", 6],
  ])("today %s (row %i) is the last column, and the line's peak sits over that column's centre", (today, row) => {
    motion(false);
    sized(326);
    const { container } = render(<ContributionGrid today={today} weeks="fit" levelOf={() => 0} pulse />);
    const rows = container.querySelectorAll(".ui-grid__row");
    for (const each of rows) expect(each.children).toHaveLength(23);
    expect(rows[row]!.children[22]!.querySelector(".ui-grid__mark")!.getAttribute("data-date")).toBe(today);
    expect(rows[row]!.children[22]!.querySelector(".ui-grid__mark")!.hasAttribute("data-today")).toBe(true);
    // Days after today in its week are blank: none on Saturday, six on Sunday.
    expect([...rows].filter((each) => each.children[22]!.classList.contains("ui-grid__cell--blank"))).toHaveLength(6 - row);
    const peak = 22 * 14 + 5.5;
    expect(container.querySelector("svg.ui-pulse path")!.getAttribute("d")).toBe(`M0 13 H${peak - 8} L${peak} 2 L${peak + 8} 13 H${peak + 8}`);
  });

  it("with play, cascades and draws the line after it", () => {
    motion(false);
    sized(326);
    const { container } = render(<ContributionGrid today={TODAY} weeks="fit" levelOf={levels(0)} pulse play />);
    const svg = container.querySelector<SVGSVGElement>("svg.ui-pulse")!;
    expect(svg.hasAttribute("data-play")).toBe(true);
    expect(svg.dataset.after).toBe("cascade");
    expect(container.querySelector(".ui-grid--cascade")).not.toBeNull();
  });

  it("follows its container when it is resized", () => {
    motion(false);
    let resize!: (width: number) => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          resize = (width) => this.callback([{ target, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
          resize(326);
        }
        disconnect() {}
        unobserve() {}
      },
    );
    const { container } = render(<ContributionGrid today={TODAY} weeks="fit" levelOf={levels(0)} />);
    expect(container.querySelector(".ui-grid__row")!.children).toHaveLength(23);
    act(() => resize(435));
    expect(container.querySelector(".ui-grid__row")!.children).toHaveLength(31);
  });
});
