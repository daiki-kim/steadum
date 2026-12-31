// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ChangedFigure } from "./index";

/**
 * DESIGN.md Motion, changed figure: the value a figure mounts with (a load, a re-fetch, a cache restore) never
 * fades (M6); a changed value is drawn as a new element carrying the marker, so its fade (components.css
 * .ui-figure[data-changed] from @starting-style) starts over, with the final value as its text.
 */
describe("ChangedFigure", () => {
  it("never marks the value it mounts with, however often it renders again with it", () => {
    const { container, rerender } = render(<ChangedFigure value={152}>152 kcal</ChangedFigure>);
    const first = container.querySelector(".ui-figure")!;
    expect(first.hasAttribute("data-changed")).toBe(false);
    rerender(<ChangedFigure value={152}>152 kcal</ChangedFigure>);
    expect(container.querySelector(".ui-figure")).toBe(first);
    expect(first.hasAttribute("data-changed")).toBe(false);
  });

  it("draws a changed value as a new element with the marker and its final text, and again for each later change", () => {
    const { container, rerender } = render(<ChangedFigure value={0}>0 kcal</ChangedFigure>);
    const first = container.querySelector(".ui-figure")!;
    rerender(<ChangedFigure value={152}>152 kcal</ChangedFigure>);
    const second = container.querySelector(".ui-figure")!;
    expect(second).not.toBe(first);
    expect(second.hasAttribute("data-changed")).toBe(true);
    expect(second.textContent).toBe("152 kcal");
    rerender(<ChangedFigure value={304}>304 kcal</ChangedFigure>);
    const third = container.querySelector(".ui-figure")!;
    expect(third).not.toBe(second);
    expect(third.hasAttribute("data-changed")).toBe(true);
    // Back to the mount value is still a change the user made.
    rerender(<ChangedFigure value={0}>0 kcal</ChangedFigure>);
    expect(container.querySelector(".ui-figure")!.hasAttribute("data-changed")).toBe(true);
  });

  it("draws the value itself when given no children, with the caller's class beside its own", () => {
    const { container } = render(<ChangedFigure value="5.4 g" className="x" />);
    const figure = container.querySelector("span")!;
    expect(figure.className).toBe("ui-figure x");
    expect(figure.textContent).toBe("5.4 g");
  });
});
