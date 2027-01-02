import { describe, expect, it } from "vitest";

import type { FoodEntry } from "@/shared/nutrition";

import {
  correctionBody,
  entryAsFood,
  mealsHref,
  progressOf,
  draftTotal,
  previewGrams,
  targetBody,
  targetDraftOf,
  todaysSetVersion,
  validateTargetDraft,
} from "./model";

const entry: FoodEntry = {
  id: "e1",
  localDate: "2026-06-10",
  meal: "lunch",
  foodId: "f1",
  name: "サラダチキン(プレーン)",
  nameEn: "Ready-to-eat chicken breast, plain",
  unit: "g",
  quantity: 110,
  basis: { calories: 105, proteinG: 23.8, fatG: 1.2, carbG: 0.3, sugarG: null, fiberG: null, saltG: 1.2 },
  sources: { calories: "typical", proteinG: "typical", fatG: "typical", carbG: "typical", sugarG: null, fiberG: null, saltG: "typical" },
  portionEstimate: false,
  estimateSnapshot: false,
  calories: 115.5,
  proteinG: 26.18,
  fatG: 1.32,
  carbG: 0.33,
  sugarG: null,
  fiberG: null,
  saltG: 1.32,
  version: 3,
};

describe("mealsHref", () => {
  it("is /meals for today and /meals/<date> for a dated day", () => {
    expect(mealsHref()).toBe("/meals");
    expect(mealsHref("2026-06-10")).toBe("/meals/2026-06-10");
  });
});

describe("progressOf", () => {
  it("is the share of the target in whole percent, the bar capped at 100", () => {
    expect(progressOf(1100, 2200)).toEqual({ percent: 50, bar: 50 });
    expect(progressOf(3300, 2200)).toEqual({ percent: 150, bar: 100 });
    expect(progressOf(0, 2200)).toEqual({ percent: 0, bar: 0 });
  });

  it("has no share for a 0 g target (a value above it is still shown in words)", () => {
    expect(progressOf(10, 0)).toBeNull();
  });

  it("has no share when no entry of the day has the value (「データなし」, not 0 %)", () => {
    expect(progressOf(null, 2200)).toBeNull();
  });
});

describe("entryAsFood", () => {
  it("is the logged snapshot: per-100 basis, name and unit, with the live food's candidates when known", () => {
    const food = entryAsFood(entry, { common: true, servings: [{ id: "pack", kind: "package", label: "1袋", labelEn: "1 pack", quantity: 110, provenance: "estimate" }] });
    expect(food).toMatchObject({ name: entry.name, nameEn: entry.nameEn, baseUnit: "g", common: true, ...entry.basis });
    expect(food.servings).toHaveLength(1);
    expect(entryAsFood(entry)).toMatchObject({ servings: [], common: false });
  });

  it("keeps the snapshot's value sources, not the live food's (FOOD-15: the tag and the citation follow the values shown)", () => {
    const derived = { ...entry, sources: { ...entry.sources, carbG: "table", sugarG: "derived" } } as const;
    expect(entryAsFood(derived, { common: true, servings: [], origin: "typical" }).sources).toEqual(derived.sources);
  });

  it("takes common-ness from the live food, not from having an English name", () => {
    expect(entryAsFood({ ...entry, nameEn: "My granola" }, { common: false, servings: [] }).common).toBe(false);
    expect(entryAsFood({ ...entry, nameEn: null }, { common: true, servings: [] }).common).toBe(true);
  });
});

describe("correctionBody", () => {
  it("carries the version and only the values that changed", () => {
    expect(correctionBody(entry, { quantity: 200, meal: "lunch", localDate: "2026-06-10" })).toEqual({ version: 3, quantity: 200 });
    expect(correctionBody(entry, { quantity: 110, meal: "dinner", localDate: "2026-06-09" })).toEqual({ version: 3, meal: "dinner", localDate: "2026-06-09" });
  });

  it("is null when nothing changed", () => {
    expect(correctionBody(entry, { quantity: 110, meal: "lunch", localDate: "2026-06-10" })).toBeNull();
  });

  it("names the candidate a new amount came from, and no candidate without a new amount (FOOD-14)", () => {
    expect(correctionBody(entry, { quantity: 200, meal: "lunch", localDate: "2026-06-10", servingId: "pack" })).toEqual({ version: 3, quantity: 200, servingId: "pack" });
    // A marked entry at the portion's grams is unchanged by taking the portion again.
    const marked = { ...entry, portionEstimate: true };
    expect(correctionBody(marked, { quantity: 110, meal: "dinner", localDate: "2026-06-10", servingId: "pack" })).toEqual({ version: 3, meal: "dinner" });
    expect(correctionBody(marked, { quantity: 110, meal: "lunch", localDate: "2026-06-10", servingId: "pack" })).toBeNull();
  });

  it("sends the amount with the portion taken on a record typed at the same grams, so the saved record gets 約 as the pressed chip shows", () => {
    expect(correctionBody(entry, { quantity: 110, meal: "lunch", localDate: "2026-06-10", servingId: "pack" })).toEqual({ version: 3, quantity: 110, servingId: "pack" });
    expect(correctionBody(entry, { quantity: 110, meal: "lunch", localDate: "2026-06-10" })).toBeNull();
  });
});

describe("target draft (kcal and a P/F/C split, DESIGN-7)", () => {
  const ok = { calories: "2000", proteinPct: "20", fatPct: "25", carbPct: "55" };
  const legacy = { id: "t", effectiveFrom: "2026-06-01", calories: 1800, proteinG: 120, fatG: 50, carbG: 210, proteinPct: null, fatPct: null, carbPct: null, version: 1 };

  it("accepts kcal 1–20000 whole and whole percents 0–100 that total 100", () => {
    expect(validateTargetDraft(ok)).toEqual({});
    expect(validateTargetDraft({ calories: "1", proteinPct: "0", fatPct: "0", carbPct: "100" })).toEqual({});
    expect(validateTargetDraft({ calories: "２０００", proteinPct: "２０", fatPct: "25", carbPct: "55" })).toEqual({});
  });

  it.each([
    [{ calories: "" }, { calories: "required" }],
    [{ calories: "0" }, { calories: "min" }],
    [{ calories: "20001" }, { calories: "max" }],
    [{ calories: "2200.5" }, { calories: "decimals" }],
    [{ proteinPct: "" }, { proteinPct: "required" }],
    [{ proteinPct: "abc" }, { proteinPct: "percent" }],
    [{ fatPct: "101" }, { fatPct: "percent" }],
    [{ carbPct: "55.5" }, { carbPct: "percent" }],
    [{ carbPct: "-1" }, { carbPct: "percent" }],
  ])("refuses %o on that field only", (change, errors) => {
    expect(validateTargetDraft({ ...ok, ...change })).toEqual(errors);
  });

  it.each([
    ["54", 99],
    ["56", 101],
  ])("refuses a total other than 100 (carb %s → %i %%) as the total, not as a field", (carbPct) => {
    expect(validateTargetDraft({ ...ok, carbPct })).toEqual({ pfcTotal: "total" });
  });

  it("sums the valid shares for the total line (an invalid one counts 0)", () => {
    expect(draftTotal(ok)).toBe(100);
    expect(draftTotal({ ...ok, carbPct: "50" })).toBe(95);
    expect(draftTotal({ ...ok, carbPct: "" })).toBe(45);
  });

  it("previews the grams the server derives; unknown while the kcal or that share is not valid", () => {
    expect(previewGrams(ok)).toEqual({ proteinPct: 100, fatPct: 56, carbPct: 275 });
    expect(previewGrams({ ...ok, calories: "" })).toEqual({ proteinPct: null, fatPct: null, carbPct: null });
    expect(previewGrams({ ...ok, calories: "0" })).toEqual({ proteinPct: null, fatPct: null, carbPct: null });
    expect(previewGrams({ ...ok, fatPct: "x" })).toEqual({ proteinPct: 100, fatPct: null, carbPct: 275 });
  });

  it("builds the POST body from the kcal and the percents, with the version of today's set", () => {
    expect(targetBody(ok, null)).toEqual({ calories: 2000, proteinPct: 20, fatPct: 25, carbPct: 55, version: null });
    expect(targetBody({ ...ok, calories: "２０００" }, 4)).toMatchObject({ calories: 2000, version: 4 });
  });

  it("starts a new target at an empty kcal and P 20 / F 25 / C 55", () => {
    expect(targetDraftOf(null)).toEqual({ calories: "", proteinPct: "20", fatPct: "25", carbPct: "55" });
  });

  it("starts from a set saved with percentages at its kcal and percents", () => {
    expect(targetDraftOf({ ...legacy, proteinPct: 30, fatPct: 20, carbPct: 50 })).toEqual({ calories: "1800", proteinPct: "30", fatPct: "20", carbPct: "50" });
  });

  it("starts from a set saved in grams only at the energy shares of its grams (largest remainder)", () => {
    expect(targetDraftOf(legacy)).toEqual({ calories: "1800", proteinPct: "27", fatPct: "25", carbPct: "48" });
    expect(targetDraftOf({ ...legacy, proteinG: 0, fatG: 0, carbG: 0 })).toEqual({ calories: "1800", proteinPct: "20", fatPct: "25", carbPct: "55" });
  });
});

describe("todaysSetVersion", () => {
  const set = (effectiveFrom: string, version: number) => ({ id: effectiveFrom, effectiveFrom, calories: 2000, proteinG: 1, fatG: 1, carbG: 1, proteinPct: null, fatPct: null, carbPct: null, version });

  it("is the version of the set that starts today, else null (a save then starts a new set)", () => {
    expect(todaysSetVersion([set("2026-06-10", 2), set("2026-06-01", 5)], "2026-06-10")).toBe(2);
    expect(todaysSetVersion([set("2026-06-01", 5)], "2026-06-10")).toBeNull();
    expect(todaysSetVersion([], "2026-06-10")).toBeNull();
  });
});
