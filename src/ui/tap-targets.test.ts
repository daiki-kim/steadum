import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * jsdom does no layout, so the 44px tap-target rule (DESIGN.md Layout, spec 14)
 * is fixed here at the stylesheet: the token is 44px and every interactive part
 * of the kit takes its minimum size from it. The E2E suite measures the real
 * rendered navigation and controls in a browser.
 */
const css = readFileSync(new URL("./styles/components.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = readFileSync(new URL("./styles/tokens.css", import.meta.url), "utf8");

/** The declarations of the first rule whose selector list contains `selector` exactly. */
function declarationsOf(selector: string): string {
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of css.matchAll(rule)) {
    const selectors = match[1]!.split(",").map((s) => s.trim());
    if (selectors.includes(selector)) return match[2]!;
  }
  throw new Error(`no rule for ${selector}`);
}

describe("tap targets", () => {
  it("defines the tap-target token as 44px", () => {
    expect(tokens).toMatch(/--tap-target:\s*44px;/);
  });

  it.each([
    ".ui-button",
    ".ui-field__input",
    ".ui-segment__option",
    ".ui-nav__link",
    ".ui-icon-button",
    ".ui-brand",
    ".ui-skip-link",
  ])("%s is at least one tap target tall", (selector) => {
    expect(declarationsOf(selector)).toMatch(/min-height:\s*var\(--tap-target\)/);
  });

  it.each([".ui-icon-button"])("%s is at least one tap target wide", (selector) => {
    expect(declarationsOf(selector)).toMatch(/min-width:\s*var\(--tap-target\)/);
  });
});

describe("design tokens", () => {
  it.each([
    ["--color-bg", "#0c0e11"],
    ["--color-surface-low", "#111417"],
    ["--color-surface", "#171a1d"],
    ["--color-surface-high", "#1d2024"],
    ["--color-surface-highest", "#23262a"],
    ["--color-primary", "#5fb88d"],
    ["--color-on-primary", "#0b2016"],
    ["--color-secondary", "#7ab3e0"],
    ["--color-tertiary", "#e3bd5b"],
    ["--color-error", "#ff7351"],
    ["--radius-control", "6px"],
    ["--radius-card", "8px"],
    ["--radius-panel", "10px"],
  ])("defines %s as %s (DESIGN.md Tokens)", (name, value) => {
    expect(tokens).toContain(`${name}: ${value};`);
  });
});

describe("focus ring", () => {
  it("is drawn with outline, which no part's own box-shadow can replace", () => {
    const ring = declarationsOf(":focus-visible");
    expect(ring).toMatch(/outline:\s*var\(--focus-ring-width\) solid var\(--focus-ring-color\)/);
    expect(ring).not.toMatch(/box-shadow/);
  });

  it("is not removed by any focus rule", () => {
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1]!.trim();
      if (!/:focus/.test(selector) || selector === ".ui-main:focus") continue;
      expect(match[2], selector).not.toMatch(/outline:\s*(none|0)/);
    }
  });
});
