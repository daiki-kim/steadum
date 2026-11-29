import { describe, expect, it } from "vitest";

import { catalogFoods } from "@/server/db/seed-data/foods";

/**
 * Spec 7.3-1 (GAP-3): solids are measured in g, drinks in ml. The common food
 * seed is checked food by food: the drinks below (named, so a new drink has to
 * be placed deliberately) are ml, everything else is g. Liquid seasonings
 * (oil, soy sauce) and the jelly drink stay g (GAP-3).
 */

const DRINKS = [
  "milk",
  "soy-milk-plain",
  "soy-milk-adjusted",
  "protein-drink",
  "canned-coffee-low-sugar",
  "sports-drink",
  "cola",
  "orange-juice",
  "vegetable-juice",
  "energy-drink",
  "green-tea-bottled",
];

/** Name words that mark a drink; a food named so must be in DRINKS (or listed below as a g exception). */
const DRINK_WORDS = /牛乳|豆乳|茶|コーヒー|ジュース|ドリンク|飲料|コーラ|水$|milk\b|tea\b|coffee|juice|drink|\bcola\b|water$/i;
const NOT_DRINKS_DESPITE_NAME = new Set([
  "energy-jelly-drink", // semi-solid (a jelly), sold and labelled by weight: g
  "milk-chocolate",
  "canned-tuna-water", // canned in water: the solid is eaten
  "canned-mackerel-water",
  "greek-yogurt-plain",
  "plain-yogurt",
]);

describe("common foods: solids in g, drinks in ml (spec 7.3-1)", () => {
  const bySlug = new Map(catalogFoods.map((f) => [f.slug, f]));

  it("every listed drink is in the seed and measured in ml (牛乳・お茶 included)", () => {
    for (const slug of DRINKS) {
      expect(bySlug.get(slug), slug).toBeDefined();
      expect(bySlug.get(slug)!.baseUnit, slug).toBe("ml");
    }
    expect(bySlug.get("milk")!.name).toBe("牛乳(普通牛乳)");
    expect(bySlug.get("green-tea-bottled")!.name).toBe("緑茶(ペットボトル)");
  });

  it("every other food is a solid measured in g, and nothing but the drinks is ml", () => {
    const solids = catalogFoods.filter((f) => !DRINKS.includes(f.slug));
    expect(solids.length).toBeGreaterThan(40);
    expect(solids.filter((f) => f.baseUnit !== "g").map((f) => f.slug)).toEqual([]);
    expect(catalogFoods.filter((f) => f.baseUnit === "ml").map((f) => f.slug).sort()).toEqual([...DRINKS].sort());
    expect(bySlug.get("rice-cooked")!.baseUnit).toBe("g");
    expect(bySlug.get("chicken-breast-skinless")!.baseUnit).toBe("g");
  });

  it("a food named like a drink is one of the listed drinks (a new drink cannot slip in as g)", () => {
    const namedLikeDrink = catalogFoods.filter((f) => (DRINK_WORDS.test(f.name) || DRINK_WORDS.test(f.nameEn)) && !NOT_DRINKS_DESPITE_NAME.has(f.slug));
    expect(namedLikeDrink.map((f) => f.slug).sort()).toEqual([...DRINKS].sort());
  });
});
