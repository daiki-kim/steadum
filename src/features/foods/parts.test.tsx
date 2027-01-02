// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { Nutrients, NutrientSources } from "@/shared/foods";

import { renderWithIntl } from "../../../tests/support/render";
import { NutrientList } from "./parts";

/**
 * FOOD-15 (DESIGN-8 3.4): 「算出」 marks a value computed in code from other values (糖質 = 炭水化物 −
 * 食物繊維), in the tiles and the lines alike, and no other value: a table, recipe, user or typical value
 * carries no per-value tag, and a list without sources (nothing recorded) tags nothing.
 */

const VALUES: Nutrients = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };
const MIXED: NutrientSources = { calories: "table", proteinG: "recipe", fatG: "user", carbG: "typical", sugarG: "derived", fiberG: "table", saltG: null };

const tagged = (container: HTMLElement) =>
  [...container.querySelectorAll(".fd-nutrients__item")].filter((item) => item.querySelector(".fd-derived")).map((item) => item.getAttribute("data-nutrient"));

describe("NutrientList 「算出」 tag", () => {
  it.each(["tiles", "lines"] as const)("tags only the derived value, under it (%s)", (variant) => {
    const { container } = renderWithIntl(<NutrientList values={VALUES} sources={MIXED} variant={variant} />);
    expect(tagged(container)).toEqual(["sugarG"]);
    const sugar = container.querySelector('[data-nutrient="sugarG"] dd')!;
    // Under the value: inside the value's cell, after the figure.
    expect(sugar.lastElementChild).toHaveClass("fd-derived");
    expect(sugar.lastElementChild).toHaveTextContent(/^算出$/);
  });

  it("reads 「calculated」 in English", () => {
    const { container } = renderWithIntl(<NutrientList values={VALUES} sources={MIXED} />, { locale: "en" });
    expect(container.querySelector(".fd-derived")).toHaveTextContent(/^calculated$/);
  });

  it("tags nothing without sources, or when no value is derived", () => {
    expect(tagged(renderWithIntl(<NutrientList values={VALUES} />).container)).toEqual([]);
    const { container } = renderWithIntl(<NutrientList values={VALUES} sources={{ ...MIXED, sugarG: "table" }} />);
    expect(tagged(container)).toEqual([]);
  });

  it("does not tag a missing value, even if a stale source says derived", () => {
    const { container } = renderWithIntl(<NutrientList values={{ ...VALUES, sugarG: null }} sources={MIXED} />);
    expect(tagged(container)).toEqual([]);
    expect(container.querySelector('[data-nutrient="sugarG"]')).toHaveTextContent("データなし");
  });
});
