import { describe, expect, it } from "vitest";

import {
  DEFAULT_PFC_SPLIT,
  driBandOf,
  gramsFromSplit,
  pfcTotal,
  splitFromGrams,
} from "@/shared/nutrition-targets";

/** DESIGN-7 / spec 7.6: grams derived from kcal and whole-percent shares (P, C 4 kcal/g; F 9 kcal/g). */
describe("gramsFromSplit", () => {
  it("derives 100 / 56 / 275 g from 2,000 kcal at 20 / 25 / 55 (F 55.56 rounds up)", () => {
    expect(gramsFromSplit(2000, { proteinPct: 20, fatPct: 25, carbPct: 55 })).toEqual({ proteinG: 100, fatG: 56, carbG: 275 });
  });

  it("rounds an exact half up (1,800 kcal × 27 % ÷ 4 = 121.5 → 122), never to even", () => {
    expect(gramsFromSplit(1800, { proteinPct: 27, fatPct: 25, carbPct: 48 }).proteinG).toBe(122);
    // 1,900 × 30 % ÷ 4 = 142.5 → 143 and × 50 % ÷ 4 = 237.5 → 238 (round-half-even would give 142 and 238).
    expect(gramsFromSplit(1900, { proteinPct: 30, fatPct: 20, carbPct: 50 })).toEqual({ proteinG: 143, fatG: 42, carbG: 238 });
  });

  it("rounds just below a half down (1 kcal × 100 % ÷ 9 = 0.11 → 0; 22 kcal × 10 % ÷ 4 = 0.55 → 1)", () => {
    expect(gramsFromSplit(1, { proteinPct: 0, fatPct: 100, carbPct: 0 })).toEqual({ proteinG: 0, fatG: 0, carbG: 0 });
    expect(gramsFromSplit(22, { proteinPct: 10, fatPct: 0, carbPct: 90 })).toEqual({ proteinG: 1, fatG: 0, carbG: 5 });
  });

  it("is exact at the top of the range (no binary drift)", () => {
    expect(gramsFromSplit(20_000, { proteinPct: 100, fatPct: 0, carbPct: 0 })).toEqual({ proteinG: 5000, fatG: 0, carbG: 0 });
    expect(gramsFromSplit(20_000, { proteinPct: 0, fatPct: 100, carbPct: 0 }).fatG).toBe(2222);
  });
});

describe("pfcTotal", () => {
  it("adds the three shares", () => {
    expect(pfcTotal({ proteinPct: 20, fatPct: 25, carbPct: 55 })).toBe(100);
    expect(pfcTotal({ proteinPct: 20, fatPct: 25, carbPct: 54 })).toBe(99);
  });
});

describe("splitFromGrams (a set saved in grams only)", () => {
  it("takes the energy shares by largest remainder: 120 / 50 / 210 g → 27 / 25 / 48", () => {
    // 480 / 450 / 840 kcal of 1,770: 27.12 / 25.42 / 47.46 → floors 99, the largest remainder (C) gets the 1.
    expect(splitFromGrams({ proteinG: 120, fatG: 50, carbG: 210 })).toEqual({ proteinPct: 27, fatPct: 25, carbPct: 48 });
  });

  it("always totals 100, also with a decimal gram and equal remainders", () => {
    for (const grams of [
      { proteinG: 1, fatG: 1, carbG: 1 },
      { proteinG: 150.5, fatG: 60, carbG: 230 },
      { proteinG: 0.1, fatG: 0, carbG: 2000 },
      { proteinG: 33.3, fatG: 14.8, carbG: 33.3 },
    ]) {
      expect(pfcTotal(splitFromGrams(grams))).toBe(100);
    }
    // 4 / 9 / 4 kcal: 23.53 / 52.94 / 23.53 → 23 / 52 / 23 = 98; two left, P and C tie (0.53) after F (0.94): F, then P.
    expect(splitFromGrams({ proteinG: 1, fatG: 1, carbG: 1 })).toEqual({ proteinPct: 24, fatPct: 53, carbPct: 23 });
  });

  it("starts from P 20 / F 25 / C 55 when every gram is 0", () => {
    expect(splitFromGrams({ proteinG: 0, fatG: 0, carbG: 0 })).toEqual(DEFAULT_PFC_SPLIT);
    expect(DEFAULT_PFC_SPLIT).toEqual({ proteinPct: 20, fatPct: 25, carbPct: 55 });
  });
});

describe("driBandOf (DRIs 2025 目標量 age band)", () => {
  it.each([
    [null, "young"],
    [18, "young"],
    [49, "young"],
    [50, "mid"],
    [64, "mid"],
    [65, "old"],
    [90, "old"],
  ] as const)("age %j → %s", (age, band) => {
    expect(driBandOf(age)).toBe(band);
  });
});
