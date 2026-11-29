import { describe, expect, it } from "vitest";

import { NUTRIENT_KEYS, type Nutrients } from "@/shared/foods";
import { defaultMealAt, defaultMealFor, scaleNutrients, sumNutrients } from "@/shared/nutrition";

const RICE: Nutrients = { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 };
const ONIGIRI: Nutrients = { calories: 175, proteinG: 4, fatG: 1.6, carbG: 36, sugarG: null, fiberG: null, saltG: 1 };

describe("scaleNutrients (value × quantity / 100)", () => {
  it("is the per-100 value at 100 and scales every nutrient in proportion", () => {
    expect(scaleNutrients(RICE, 100)).toEqual(RICE);
    expect(scaleNutrients(RICE, 150)).toEqual({
      calories: 234,
      proteinG: 3.75,
      fatG: 0.45,
      carbG: 55.65,
      sugarG: 53.4,
      fiberG: 2.25,
      saltG: 0,
    });
    expect(scaleNutrients(RICE, 50)).toEqual({
      calories: 78,
      proteinG: 1.25,
      fatG: 0.15,
      carbG: 18.55,
      sugarG: 17.8,
      fiberG: 0.75,
      saltG: 0,
    });
  });

  it("keeps a missing value missing (null), never 0", () => {
    const scaled = scaleNutrients(ONIGIRI, 110);
    expect(scaled.sugarG).toBeNull();
    expect(scaled.fiberG).toBeNull();
    expect(scaled).toMatchObject({ calories: 192.5, proteinG: 4.4, fatG: 1.76, carbG: 39.6, saltG: 1.1 });
  });

  it("rounds to the column scale (kcal 2 places, grams 3) without binary drift", () => {
    // 0.1 × 3 / 100 drifts in floating point (0.30000000000000004 / 100).
    const basis: Nutrients = { calories: 33.33, proteinG: 0.1, fatG: 1.234, carbG: 0.005, sugarG: 0, fiberG: 0, saltG: 0 };
    expect(scaleNutrients(basis, 3)).toEqual({ calories: 1, proteinG: 0.003, fatG: 0.037, carbG: 0, sugarG: 0, fiberG: 0, saltG: 0 });
    // Half-way values round up like Postgres numeric: 0.5 kcal × 1 / 100 = 0.005 → 0.01.
    expect(scaleNutrients({ ...basis, calories: 0.5 }, 1).calories).toBe(0.01);
    expect(scaleNutrients({ ...basis, proteinG: 0.05 }, 1).proteinG).toBe(0.001);
    // 1.005 is 1.00499999… in binary (1.005 * 100 = 100.49999…); the exact 1.005 must round up to 1.01.
    expect(scaleNutrients({ ...basis, calories: 1.005 }, 100).calories).toBe(1.01);
    expect(scaleNutrients(RICE, 0.001).calories).toBe(0);
    expect(scaleNutrients(RICE, 100_000)).toMatchObject({ calories: 156_000, carbG: 37_100 });
  });
});

describe("sumNutrients", () => {
  it("adds every nutrient and is complete when nothing is missing", () => {
    const totals = sumNutrients([scaleNutrients(RICE, 150), scaleNutrients(RICE, 50)]);
    expect(totals.calories).toEqual({ value: 312, complete: true });
    expect(totals.proteinG).toEqual({ value: 5, complete: true });
    expect(totals.carbG).toEqual({ value: 74.2, complete: true });
    expect(Object.keys(totals)).toEqual([...NUTRIENT_KEYS]);
  });

  it("adds only the known values and marks a nutrient incomplete when any entry lacks it", () => {
    const totals = sumNutrients([scaleNutrients(RICE, 100), scaleNutrients(ONIGIRI, 100)]);
    expect(totals.sugarG).toEqual({ value: 35.6, complete: false });
    expect(totals.fiberG).toEqual({ value: 1.5, complete: false });
    expect(totals.calories).toEqual({ value: 331, complete: true });
    expect(totals.saltG).toEqual({ value: 1, complete: true });
  });

  it("is null (「データなし」), not 0, when every entry lacks the value, and not complete", () => {
    expect(sumNutrients([ONIGIRI]).sugarG).toEqual({ value: null, complete: false });
    expect(sumNutrients([ONIGIRI, ONIGIRI]).fiberG).toEqual({ value: null, complete: false });
  });

  it("is the known value, not null, when one entry has it, even if that value is 0", () => {
    expect(sumNutrients([ONIGIRI, scaleNutrients(RICE, 100)]).saltG).toEqual({ value: 1, complete: true });
    expect(sumNutrients([ONIGIRI, { ...ONIGIRI, sugarG: 0 }]).sugarG).toEqual({ value: 0, complete: false });
  });

  it("sums decimals without binary drift", () => {
    const tenth: Nutrients = { calories: 0.1, proteinG: 0.1, fatG: 0.1, carbG: 0.1, sugarG: 0.1, fiberG: 0.1, saltG: 0.1 };
    expect(sumNutrients([tenth, { ...tenth, proteinG: 0.2 }]).proteinG.value).toBe(0.3);
    expect(sumNutrients([tenth, tenth, tenth]).calories.value).toBe(0.3);
  });

  it("is 0 and complete for a day with no entries", () => {
    const totals = sumNutrients([]);
    for (const key of NUTRIENT_KEYS) expect(totals[key]).toEqual({ value: 0, complete: true });
  });
});

describe("the default meal slot (one rule for 「食品を追加」 and 「メニューから追加」)", () => {
  it.each([
    [0, "snack"],
    [3, "snack"],
    [4, "breakfast"],
    [9, "breakfast"],
    [10, "lunch"],
    [15, "lunch"],
    [16, "dinner"],
    [21, "dinner"],
    [22, "snack"],
    [23, "snack"],
  ] as const)("hour %i → %s", (hour, meal) => {
    expect(defaultMealAt(hour)).toBe(meal);
  });

  it("reads the hour in the owner's time zone, not the device's", () => {
    const instant = new Date("2026-06-10T23:30:00Z");
    expect(defaultMealFor(instant, "Asia/Tokyo")).toBe("breakfast"); // 08:30
    expect(defaultMealFor(instant, "UTC")).toBe("snack"); // 23:30
    expect(defaultMealFor(new Date("2026-06-10T06:00:00Z"), "Asia/Tokyo")).toBe("lunch"); // 15:00
    expect(defaultMealFor(new Date("2026-06-10T12:00:00Z"), "Asia/Tokyo")).toBe("dinner"); // 21:00
  });
});
