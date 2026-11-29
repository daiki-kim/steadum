// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Logo } from "./logo";
import { LIGHT_COLORS, LOGO_MARKS, markColors, markVariantFor } from "./marks";

const ROOT = process.cwd();

/** The value of a custom property in src/ui/styles/tokens.css. */
function token(name: string): string {
  const css = readFileSync(join(ROOT, "src/ui/styles/tokens.css"), "utf8");
  const match = new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css);
  if (!match) throw new Error(`no ${name} in tokens.css`);
  return match[1]!.toLowerCase();
}

describe("the mark's geometry (PO 2026-11-29, logo D Calm Pulse)", () => {
  it("keeps the three drawings of the chosen design: regular, 32px and 16px", () => {
    expect(LOGO_MARKS.regular).toEqual({
      stroke: 4,
      lines: ["M5 30H19", "M32 30H43"],
      peak: "M19 30C22.5 30 22.5 15 25.5 15C28.5 15 28.5 30 32 30",
    });
    expect(LOGO_MARKS.small).toEqual({
      stroke: 5.5,
      lines: ["M4 32H18", "M33 32H44"],
      peak: "M18 32C22 32 22 13 25.5 13C29 13 29 32 33 32",
    });
    expect(LOGO_MARKS.tiny).toEqual({
      stroke: 7,
      lines: ["M4 33H17", "M34 33H44"],
      peak: "M17 33C21.5 33 21.5 11 25.5 11C29.5 11 29.5 33 34 33",
    });
  });

  it.each([
    [16, "tiny"],
    [23, "tiny"],
    [24, "small"],
    [32, "small"],
    [33, "regular"],
    [72, "regular"],
  ] as const)("a %ipx mark uses the %s drawing", (size, variant) => {
    expect(markVariantFor(size)).toBe(variant);
  });

  it("draws in the tokens' text and primary colors, and in the light-background pair", () => {
    expect(markColors).toEqual({ line: token("--color-text"), peak: token("--color-primary") });
    expect(LIGHT_COLORS).toEqual({ line: "#15181b", peak: "#3f8f69" });
  });
});

describe("Logo", () => {
  it("is a decorative mark beside the brand name, which is read as text", () => {
    const { container } = render(<Logo size={28} />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(svg).toHaveAttribute("viewBox", "0 0 48 48");
    expect(svg).toHaveAttribute("width", "28");
    expect(screen.getByText("Steadum")).toHaveClass("ui-logo__wordmark");
    expect(container.textContent).toBe("Steadum");
  });

  it("paints the flat lines in the text color and only the peak in the accent (CSS classes on the token colors)", () => {
    const { container } = render(<Logo size={40} />);
    const lines = [...container.querySelectorAll("path.ui-logo__line")].map((p) => p.getAttribute("d"));
    const peaks = [...container.querySelectorAll("path.ui-logo__peak")].map((p) => p.getAttribute("d"));
    expect(lines).toEqual(LOGO_MARKS.regular.lines);
    expect(peaks).toEqual([LOGO_MARKS.regular.peak]);
    for (const path of container.querySelectorAll("path")) {
      expect(path).toHaveAttribute("stroke-width", "4");
      expect(path).not.toHaveAttribute("stroke");
    }
    const css = readFileSync(join(ROOT, "src/ui/styles/components.css"), "utf8");
    expect(css).toMatch(/\.ui-logo__line\s*\{[^}]*stroke:\s*var\(--color-text\)/);
    expect(css).toMatch(/\.ui-logo__peak\s*\{[^}]*stroke:\s*var\(--color-primary\)/);
    expect(css).toMatch(/\.ui-logo__wordmark\s*\{[^}]*font-weight:\s*var\(--weight-strong\)[^}]*letter-spacing:\s*var\(--tracking-heading\)/);
  });

  it("uses the thicker drawing at a small size", () => {
    const { container } = render(<Logo size={24} />);
    expect(container.querySelector("path.ui-logo__peak")).toHaveAttribute("d", LOGO_MARKS.small.peak);
    expect(container.querySelector("path")).toHaveAttribute("stroke-width", "5.5");
  });

  it("can leave the wordmark out, and carry a caption under it", () => {
    const { container, rerender } = render(<Logo size={24} wordmark={false} />);
    expect(container.textContent).toBe("");
    rerender(<Logo size={28} caption="記録を、静かに積み上げる" />);
    expect(container.textContent).toBe("Steadum記録を、静かに積み上げる");
    expect(screen.getByText("記録を、静かに積み上げる")).toHaveClass("ui-logo__caption");
  });
});
