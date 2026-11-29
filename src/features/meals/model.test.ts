import { describe, expect, it } from "vitest";

import type { FoodEntry } from "@/shared/nutrition";

import {
  correctionBody,
  dayNavigation,
  entryAsFood,
  mealsHref,
  progressOf,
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

describe("dayNavigation", () => {
  it("offers the previous day and the next day up to today, never past it", () => {
    expect(dayNavigation("2026-06-09", "2026-06-10")).toEqual({ previous: "2026-06-08", next: "2026-06-10", isToday: false, isFuture: false });
    expect(dayNavigation("2026-06-10", "2026-06-10")).toEqual({ previous: "2026-06-09", next: null, isToday: true, isFuture: false });
  });

  it("crosses month and year boundaries", () => {
    expect(dayNavigation("2026-03-01", "2026-06-10").previous).toBe("2026-02-28");
    expect(dayNavigation("2025-12-31", "2026-06-10").next).toBe("2026-01-01");
  });

  it("marks a day after today as future, with no next day", () => {
    expect(dayNavigation("2026-06-11", "2026-06-10")).toMatchObject({ isFuture: true, isToday: false, next: null });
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
    const food = entryAsFood(entry, { common: true, servings: [{ id: "pack", kind: "package", label: "1袋", labelEn: "1 pack", quantity: 110 }] });
    expect(food).toMatchObject({ name: entry.name, nameEn: entry.nameEn, baseUnit: "g", common: true, ...entry.basis });
    expect(food.servings).toHaveLength(1);
    expect(entryAsFood(entry)).toMatchObject({ servings: [], common: false });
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
});

describe("target draft", () => {
  const ok = { calories: "2200", proteinG: "150", fatG: "60.5", carbG: "260" };

  it("accepts the API's bounds: kcal 1–20000 whole, grams 0–2000 with one decimal", () => {
    expect(validateTargetDraft(ok)).toEqual({});
    expect(validateTargetDraft({ calories: "1", proteinG: "0", fatG: "2000", carbG: "0.1" })).toEqual({});
    expect(validateTargetDraft({ calories: "２２００", proteinG: "１５０", fatG: "60", carbG: "260" })).toEqual({});
  });

  it.each([
    [{ calories: "" }, { calories: "required" }],
    [{ calories: "0" }, { calories: "min" }],
    [{ calories: "20001" }, { calories: "max" }],
    [{ calories: "2200.5" }, { calories: "decimals" }],
    [{ proteinG: "abc" }, { proteinG: "invalid" }],
    [{ fatG: "2000.1" }, { fatG: "max" }],
    [{ carbG: "10.25" }, { carbG: "decimals" }],
    [{ carbG: "-1" }, { carbG: "invalid" }],
  ])("refuses %o", (change, errors) => {
    expect(validateTargetDraft({ ...ok, ...change })).toEqual(errors);
  });

  it("builds the POST body with the version of today's set (null when none starts today)", () => {
    expect(targetBody(ok, null)).toEqual({ calories: 2200, proteinG: 150, fatG: 60.5, carbG: 260, version: null });
    expect(targetBody({ ...ok, calories: "２２００" }, 4)).toMatchObject({ calories: 2200, version: 4 });
  });

  it("starts from the current set, or empty", () => {
    expect(targetDraftOf(null)).toEqual({ calories: "", proteinG: "", fatG: "", carbG: "" });
    expect(targetDraftOf({ id: "t", effectiveFrom: "2026-06-01", calories: 2200, proteinG: 150.5, fatG: 60, carbG: 260, version: 1 })).toEqual({ calories: "2200", proteinG: "150.5", fatG: "60", carbG: "260" });
  });
});

describe("todaysSetVersion", () => {
  const set = (effectiveFrom: string, version: number) => ({ id: effectiveFrom, effectiveFrom, calories: 2000, proteinG: 1, fatG: 1, carbG: 1, version });

  it("is the version of the set that starts today, else null (a save then starts a new set)", () => {
    expect(todaysSetVersion([set("2026-06-10", 2), set("2026-06-01", 5)], "2026-06-10")).toBe(2);
    expect(todaysSetVersion([set("2026-06-01", 5)], "2026-06-10")).toBeNull();
    expect(todaysSetVersion([], "2026-06-10")).toBeNull();
  });
});
