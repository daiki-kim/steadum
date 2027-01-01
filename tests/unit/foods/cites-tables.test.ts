import { describe, expect, it } from "vitest";

import { citesTables, type NutrientSources } from "@/shared/foods";

/**
 * FOOD-15 (DESIGN-8 3.7): the tables are cited iff a shown value rests on them — their own value, a value
 * derived from them, or a dish computed from table foods. Own, typical and unrecorded values cite nothing.
 */

const NONE: NutrientSources = { calories: null, proteinG: null, fatG: null, carbG: null, sugarG: null, fiberG: null, saltG: null };

describe("citesTables", () => {
  it.each(["table", "derived", "recipe"] as const)("cites for a %s value", (source) => {
    expect(citesTables({ ...NONE, fiberG: source })).toBe(true);
  });

  it.each(["user", "typical"] as const)("does not cite for %s values", (source) => {
    const all = Object.fromEntries(Object.keys(NONE).map((key) => [key, source])) as NutrientSources;
    expect(citesTables(all)).toBe(false);
  });

  it("does not cite when nothing is recorded (an entry logged before FOOD-15)", () => {
    expect(citesTables(NONE)).toBe(false);
  });

  it("looks only at the values shown", () => {
    const sources: NutrientSources = { ...NONE, calories: null, proteinG: "table" };
    expect(citesTables(sources, ["calories"])).toBe(false);
    expect(citesTables(sources, ["calories", "proteinG"])).toBe(true);
  });
});
