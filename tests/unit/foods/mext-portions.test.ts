import { describe, expect, it } from "vitest";

import { catalogServingRows, catalogId, defaultSeedData, mextSlug, portionServingId } from "@/server/db/seed";
import { mextData } from "@/server/db/seed-data/mext";
import { formatMextPortions, mextPortions, seedPortionContext, validateMextPortions, type PortionContext } from "@/server/db/seed-data/mext-portions";
import { MEXT_TWINS } from "@/server/db/seed-data/twins";
import { SERVING_QUANTITY_MAX } from "@/shared/foods";

import { EVERYDAY_FOOD_REFS } from "./everyday-foods";

/**
 * FOOD-14 (DESIGN-8 3.1, 3.4): natural portions of the table foods, drafted
 * in a Claude Code session and committed as mext-2023.portions.json. Every
 * portion is an estimate; the validator keeps the file to portions (the only
 * number it takes is a portion's grams), within a candidate's bounds.
 */

const CONTEXT: PortionContext = { refs: ["01111", "07012", "01088"], twins: new Set(["01088"]) };

const valid = () => ({
  about: "portions",
  foods: [
    { ref: "01111", portions: [{ kind: "serving", label: "1個", labelEn: "1 rice ball", grams: 100 }] },
    {
      ref: "07012",
      portions: [
        { kind: "serving", label: "1粒", labelEn: "1 strawberry", grams: 15 },
        { kind: "package", label: "1パック", labelEn: "1 pack", grams: 250.5 },
      ],
    },
  ],
});

type Portion = Record<string, unknown>;
const withPortion = (i: number, j: number, change: (portion: Portion) => void) => {
  const file = valid();
  change(file.foods[i]!.portions[j] as Portion);
  return file;
};

describe("validateMextPortions (FOOD-14)", () => {
  it("accepts a well-formed file", () => {
    expect(validateMextPortions(valid(), CONTEXT)).toEqual([]);
  });

  it("rejects a number anywhere but a portion's grams: an added nutrient, a numeric label or ref", () => {
    expect(validateMextPortions(withPortion(0, 0, (p) => (p.calories = 168)), CONTEXT)).toEqual([
      "$.foods[0].portions[0].calories: number field (only a portion's grams is a number)",
      "$.foods[0] (01111).portions[0].calories: unknown key",
    ]);
    const onEntry = valid() as { foods: Record<string, unknown>[] };
    onEntry.foods[0]!.calories = 168;
    expect(validateMextPortions(onEntry, CONTEXT)).toContain("$.foods[0].calories: number field (only a portion's grams is a number)");
    expect(validateMextPortions(withPortion(1, 0, (p) => (p.label = 1)), CONTEXT)).toContain("$.foods[1].portions[0].label: number field (only a portion's grams is a number)");
    expect(validateMextPortions(withPortion(0, 0, (p) => (p.grams = null)), CONTEXT)).toContain("$.foods[0].portions[0].grams: null field (only a portion's grams is a number)");
  });

  it("keeps grams within a conversion candidate's bounds: > 0, at most SERVING_QUANTITY_MAX, 3 decimals", () => {
    const grams = (value: unknown) => validateMextPortions(withPortion(0, 0, (p) => (p.grams = value)), CONTEXT);
    expect(grams(0)).toEqual(["$.foods[0] (01111).portions[0].grams: must be > 0 and at most 100000"]);
    expect(grams(-5)).toEqual(["$.foods[0] (01111).portions[0].grams: must be > 0 and at most 100000"]);
    expect(grams(SERVING_QUANTITY_MAX + 0.001)).toEqual(["$.foods[0] (01111).portions[0].grams: must be > 0 and at most 100000"]);
    expect(grams(SERVING_QUANTITY_MAX)).toEqual([]);
    expect(grams(0.001)).toEqual([]);
    expect(grams(1.0005)).toEqual(["$.foods[0] (01111).portions[0].grams: more than 3 decimals"]);
    expect(grams("100")).toEqual(["$.foods[0] (01111).portions[0].grams: missing or not a number"]);
  });

  it("needs a known, unique, sorted 食品番号 that is not a seed twin", () => {
    const unknown = valid();
    unknown.foods[0]!.ref = "00000";
    expect(validateMextPortions(unknown, CONTEXT)).toEqual(["$.foods[0] (00000): no such 食品番号"]);
    const twin = valid();
    twin.foods[1]!.ref = "01088";
    expect(validateMextPortions(twin, CONTEXT)).toEqual(["$.foods[1] (01088): a seed twin keeps the seed's portions", "$.foods[1] (01088): not sorted by 食品番号"]);
    const unsorted = valid();
    unsorted.foods.reverse();
    expect(validateMextPortions(unsorted, CONTEXT)).toEqual(["$.foods[1] (01111): not sorted by 食品番号"]);
    const repeated = valid();
    repeated.foods[1]!.ref = "01111";
    expect(validateMextPortions(repeated, CONTEXT)).toEqual(["$.foods[1] (01111): repeated"]);
  });

  it("needs 1 to 12 portions, each with a known kind and labels that are short, present and not repeated", () => {
    const none = valid();
    none.foods[0]!.portions = [];
    expect(validateMextPortions(none, CONTEXT)).toEqual(["$.foods[0] (01111).portions: 1 to 12 portions"]);
    const many = valid();
    many.foods[0]!.portions = Array.from({ length: 13 }, (_, i) => ({ kind: "serving", label: `${i + 1}個`, labelEn: `${i + 1} pieces`, grams: 10 }));
    expect(validateMextPortions(many, CONTEXT)).toEqual(["$.foods[0] (01111).portions: 1 to 12 portions"]);
    expect(validateMextPortions(withPortion(0, 0, (p) => (p.kind = "bowl")), CONTEXT)).toEqual(["$.foods[0] (01111).portions[0].kind: one of package, serving"]);
    expect(validateMextPortions(withPortion(0, 0, (p) => (p.labelEn = " ")), CONTEXT)).toEqual(["$.foods[0] (01111).portions[0].labelEn: missing or blank"]);
    expect(validateMextPortions(withPortion(0, 0, (p) => (p.label = "あ".repeat(65))), CONTEXT)).toEqual(["$.foods[0] (01111).portions[0].label: longer than 64"]);
    expect(validateMextPortions(withPortion(1, 1, (p) => (p.label = "1粒")), CONTEXT)).toEqual(["$.foods[1] (07012).portions[1].label: 「1粒」 repeated"]);
    expect(validateMextPortions(withPortion(0, 0, (p) => (p.provenance = "estimate")), CONTEXT)).toEqual(["$.foods[0] (01111).portions[0].provenance: unknown key"]);
  });
});

describe("the committed portions (FOOD-14)", () => {
  it("are valid and in canonical form", () => {
    expect(validateMextPortions(mextPortions, seedPortionContext())).toEqual([]);
    expect(formatMextPortions(mextPortions)).toBe(formatMextPortions(JSON.parse(formatMextPortions(mextPortions))));
  });

  it("give every food of the everyday list at least one portion, the list being about 300 table foods", () => {
    expect(EVERYDAY_FOOD_REFS.length).toBeGreaterThanOrEqual(300);
    expect(new Set(EVERYDAY_FOOD_REFS).size).toBe(EVERYDAY_FOOD_REFS.length);
    const tableRefs = new Set(mextData.foods.map((food) => food.ref));
    expect(EVERYDAY_FOOD_REFS.filter((ref) => !tableRefs.has(ref))).toEqual([]);
    // A twin's portions are the seed food's; every other food's come from the portions file.
    const twinOf = new Map(Object.entries(MEXT_TWINS).map(([slug, ref]) => [ref, slug]));
    const withCandidates = new Set(catalogServingRows().map((row) => row.foodId));
    const foodIdOf = (ref: string) => catalogId("food", twinOf.get(ref) ?? mextSlug(ref));
    expect(EVERYDAY_FOOD_REFS.filter((ref) => !withCandidates.has(foodIdOf(ref)))).toEqual([]);
  });

  it("become estimate candidates of their table food in the seed, beside the seed's own portions", () => {
    const rows = catalogServingRows();
    const rice = catalogId("food", "rice-cooked");
    // A twin keeps the seed's portions only.
    expect(rows.filter((row) => row.foodId === rice).map((row) => [row.label, row.quantity])).toEqual([["茶碗1杯", 150]]);
    for (const entry of mextPortions.foods) {
      const foodId = catalogId("food", mextSlug(entry.ref));
      const seeded = rows.filter((row) => row.foodId === foodId);
      expect(
        seeded.map((row) => ({ kind: row.kind, label: row.label, labelEn: row.labelEn, quantity: row.quantity, position: row.position, provenance: row.provenance })),
        entry.ref,
      ).toEqual(entry.portions.map((p, position) => ({ kind: p.kind, label: p.label, labelEn: p.labelEn, quantity: p.grams, position, provenance: "estimate" })));
      expect(seeded.map((row) => row.id)).toEqual(entry.portions.map((p) => portionServingId(entry.ref, p.label)));
    }
    expect(Object.values(MEXT_TWINS).some((ref) => mextPortions.foods.some((entry) => entry.ref === ref))).toBe(false);
    expect(rows.every((row) => row.provenance === "estimate")).toBe(true);
  });

  it("name a portion only: no 「(可食部)」 (every portion is edible grams) and no dry weight on a cooked food's", () => {
    const labels = catalogServingRows().flatMap((row) => [row.label, row.labelEn ?? ""]);
    expect(labels.filter((label) => /可食部|edible|乾麺|dry\)/.test(label))).toEqual([]);
  });

  it("key a portion's id by its food and label, so reordering or dropping another portion keeps it", () => {
    const honey = catalogId("food", mextSlug("03022"));
    const tbsp = { kind: "serving" as const, label: "大さじ1", labelEn: "1 tbsp", grams: 21 };
    const tsp = { kind: "serving" as const, label: "小さじ1", labelEn: "1 tsp", grams: 7 };
    const idsOf = (portions: (typeof tbsp)[]) =>
      new Map(
        catalogServingRows({ ...defaultSeedData, portions: { about: "test", foods: [{ ref: "03022", portions }] } })
          .filter((row) => row.foodId === honey)
          .map((row) => [row.label, row.id]),
      );
    const both = idsOf([tbsp, tsp]);
    expect(both.get("小さじ1")).toBe(portionServingId("03022", "小さじ1"));
    expect(idsOf([tsp, tbsp]).get("小さじ1")).toBe(both.get("小さじ1"));
    expect(idsOf([tsp]).get("小さじ1")).toBe(both.get("小さじ1"));
    expect(both.get("大さじ1")).not.toBe(both.get("小さじ1"));
  });
});

describe("portion words across forms of one food (FOOD-19)", () => {
  const labels = (foodId: string) => catalogServingRows().filter((row) => row.foodId === foodId).map((row) => row.label);

  it("name dry and boiled spaghetti's portion with the same word as the noodles and dishes, 「1人前」", () => {
    expect(labels(catalogId("food", mextSlug("01063")))).toEqual(["1人前"]);
    expect(labels(catalogId("food", "spaghetti-boiled"))).toEqual(["1人前"]);
    expect(labels(catalogId("food", mextSlug("01149")))).toEqual(["1人前"]);
  });
});
