// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FirstRecordMark, PulseLine, Reveal, Stepper } from "./index";

/**
 * MOTION-2: the Moments parts (DESIGN.md Motion > Moments). A part plays only when asked (play), and renders its
 * final state otherwise and under reduced motion: no data-play, no inline transform or dash offset. The frames
 * themselves are CSS (src/ui/styles/components.css, fenced by src/ui/style-contract.test.ts) and are measured in a
 * real browser (tests/e2e/motion.spec.ts).
 */

function motion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)", media: query, addEventListener() {}, removeEventListener() {} })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PulseLine", () => {
  it("is a fixed 120px line with its peak in the middle, hidden from assistive technology", () => {
    motion(false);
    const { container } = render(<PulseLine />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("class")).toBe("ui-pulse");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("width")).toBe("120");
    expect(svg.getAttribute("viewBox")).toBe("0 0 120 16");
    const path = svg.querySelector("path")!;
    expect(path.getAttribute("d")).toBe("M0 13 H52 L60 2 L68 13 H120");
    expect(path.getAttribute("pathLength")).toBe("1");
  });

  it("takes a map's width and peak", () => {
    motion(false);
    const { container } = render(<PulseLine width={319} peak={313.5} />);
    expect(container.querySelector("svg")!.getAttribute("width")).toBe("319");
    // The right foot of the peak runs past a peak this close to the end, never back.
    expect(container.querySelector("path")!.getAttribute("d")).toBe("M0 13 H305.5 L313.5 2 L321.5 13 H321.5");
  });

  it("renders drawn without play: no data-play and no dash offset of its own", () => {
    motion(false);
    const { container } = render(<PulseLine />);
    const svg = container.querySelector("svg")!;
    expect(svg.hasAttribute("data-play")).toBe(false);
    expect(container.querySelector("path")!.hasAttribute("stroke-dashoffset")).toBe(false);
    expect(container.querySelector("path")!.getAttribute("style")).toBeNull();
  });

  it("plays once when asked, and renders drawn under reduced motion even then", () => {
    motion(false);
    const played = render(<PulseLine play />);
    expect(played.container.querySelector("svg")!.hasAttribute("data-play")).toBe(true);
    played.unmount();
    motion(true);
    const reduced = render(<PulseLine play />);
    expect(reduced.container.querySelector("svg")!.hasAttribute("data-play")).toBe(false);
  });
});

describe("FirstRecordMark (E4)", () => {
  it("draws the 120px Pulse line once, above its phrase, as it mounts", () => {
    motion(false);
    const { container } = render(<FirstRecordMark>Your first meal record.</FirstRecordMark>);
    const mark = container.querySelector(".ui-first-record")!;
    const [line, phrase] = [...mark.children];
    expect(line!.getAttribute("class")).toBe("ui-pulse");
    expect(line!.getAttribute("width")).toBe("120");
    expect(line!.hasAttribute("data-play")).toBe(true);
    expect(phrase!.textContent).toBe("Your first meal record.");
  });

  it("renders a static line and the phrase under reduced motion", () => {
    motion(true);
    const { container } = render(<FirstRecordMark>最初の食事の記録です</FirstRecordMark>);
    expect(container.querySelector("svg.ui-pulse")!.hasAttribute("data-play")).toBe(false);
    expect(screen.getByText("最初の食事の記録です")).toBeTruthy();
  });
});

describe("Reveal", () => {
  it("wraps its children at rest without play", () => {
    motion(false);
    render(
      <Reveal className="x">
        <p>a</p>
        <p>b</p>
      </Reveal>,
    );
    const root = screen.getByText("a").parentElement!;
    expect(root.className).toBe("ui-reveal x");
    expect(root.hasAttribute("data-play")).toBe(false);
    expect([...root.children].every((child) => !child.getAttribute("style"))).toBe(true);
  });

  it("plays when asked, and not under reduced motion", () => {
    motion(false);
    const played = render(
      <Reveal play>
        <p>a</p>
      </Reveal>,
    );
    expect(played.getByText("a").parentElement!.hasAttribute("data-play")).toBe(true);
    played.unmount();
    motion(true);
    const reduced = render(
      <Reveal play>
        <p>a</p>
      </Reveal>,
    );
    expect(reduced.getByText("a").parentElement!.hasAttribute("data-play")).toBe(false);
  });
});

describe("Stepper", () => {
  it("renders five hidden segments, done, current and upcoming, and the visible n / 5", () => {
    motion(false);
    const { container } = render(<Stepper step={2} />);
    const segments = [...container.querySelectorAll(".ui-stepper__segment")];
    expect(segments).toHaveLength(5);
    for (const segment of segments) expect(segment.getAttribute("aria-hidden")).toBe("true");
    expect(segments.map((segment) => segment.getAttribute("data-state"))).toEqual(["done", "current", "upcoming", "upcoming", "upcoming"]);
    expect(screen.getByText("2 / 5")).toBeVisible();
    expect(container.querySelector(".ui-stepper")!.hasAttribute("data-play")).toBe(false);
    expect(container.querySelector("[style]")).toBeNull();
  });

  it.each([
    [0, 1, ["current", "upcoming", "upcoming", "upcoming", "upcoming"]],
    [6, 5, ["done", "done", "done", "done", "current"]],
  ])("draws step %i at the nearest end (%i / 5)", (step, shown, states) => {
    motion(false);
    const { container } = render(<Stepper step={step} />);
    expect(screen.getByText(`${shown} / 5`)).toBeVisible();
    expect([...container.querySelectorAll(".ui-stepper__segment")].map((segment) => segment.getAttribute("data-state"))).toEqual(states);
  });

  it("fills the current segment only when asked, and not under reduced motion", () => {
    motion(false);
    const played = render(<Stepper step={5} play />);
    expect(played.container.querySelector(".ui-stepper")!.hasAttribute("data-play")).toBe(true);
    expect(played.getByText("5 / 5")).toBeVisible();
    played.unmount();
    motion(true);
    const reduced = render(<Stepper step={3} play />);
    expect(reduced.container.querySelector(".ui-stepper")!.hasAttribute("data-play")).toBe(false);
  });
});
