import { describe, expect, it } from "vitest";

import { CALORIES_DECIMALS, GRAMS_DECIMALS, perHundred } from "@/shared/foods";

/**
 * FOOD-17: label values typed per serving are stored per 100, rounded to the
 * column scale (kcal numeric(9,2), grams numeric(9,3)), half up.
 */
describe("perHundred", () => {
  it("converts a label's per-serving value to per 100 (336 kcal per 60 g is 560)", () => {
    expect(perHundred(336, 60, CALORIES_DECIMALS)).toBe(560);
    expect(perHundred(21.6, 60, GRAMS_DECIMALS)).toBe(36);
    expect(perHundred(0.3, 60, GRAMS_DECIMALS)).toBe(0.5);
    expect(perHundred(0, 60, GRAMS_DECIMALS)).toBe(0);
  });

  it("rounds to the column scale: 2 decimals for kcal, 3 for grams", () => {
    expect(perHundred(100, 30, CALORIES_DECIMALS)).toBe(333.33);
    expect(perHundred(200, 30, CALORIES_DECIMALS)).toBe(666.67);
    expect(perHundred(2.8, 60, GRAMS_DECIMALS)).toBe(4.667);
    expect(perHundred(1, 3, GRAMS_DECIMALS)).toBe(33.333);
  });

  it("rounds an exact half up, where floating point would round it down", () => {
    // 0.01 × 100 / 8 = 0.125 and 0.001 × 100 / 8 = 0.0125 exactly.
    expect(perHundred(0.01, 8, CALORIES_DECIMALS)).toBe(0.13);
    expect(perHundred(0.001, 8, GRAMS_DECIMALS)).toBe(0.013);
    // 1.005 is stored as 1.00499…; a per-100 of exactly 1.005 still rounds up.
    expect(perHundred(1.005, 100, CALORIES_DECIMALS)).toBe(1.01);
  });

  it("keeps fractional amounts exact (a 12.5 g serving)", () => {
    expect(perHundred(50, 12.5, CALORIES_DECIMALS)).toBe(400);
    expect(perHundred(0.1, 0.001, GRAMS_DECIMALS)).toBe(10000);
  });

  it("converts a typed value with more decimals than the column exactly, rounding once (review FOOD-17 P2)", () => {
    // 0.0015 × 100 / 1 = 0.15 exactly; rounding the input to thousandths first gave 0.2.
    expect(perHundred(0.0015, 1, GRAMS_DECIMALS)).toBe(0.15);
    expect(perHundred(0.0004, 1, GRAMS_DECIMALS)).toBe(0.04);
    expect(perHundred(0.00001, 1, GRAMS_DECIMALS)).toBe(0.001);
    expect(perHundred(0.000004, 1, GRAMS_DECIMALS)).toBe(0);
    expect(perHundred(1e-7, 0.001, GRAMS_DECIMALS)).toBe(0.01);
    expect(perHundred(12.34567, 7, CALORIES_DECIMALS)).toBe(176.37);
  });

  it("refuses inputs outside its precondition instead of returning a wrong number", () => {
    // BigInt division truncates toward zero, so a negative value would round the wrong way (-8.32 for -8.333…).
    expect(() => perHundred(-5, 60, CALORIES_DECIMALS)).toThrow(RangeError);
    expect(() => perHundred(Infinity, 60, CALORIES_DECIMALS)).toThrow(RangeError);
    expect(() => perHundred(Number.NaN, 60, CALORIES_DECIMALS)).toThrow(RangeError);
    expect(() => perHundred(1, 0, CALORIES_DECIMALS)).toThrow(RangeError);
    expect(() => perHundred(1, -1, CALORIES_DECIMALS)).toThrow(RangeError);
    expect(() => perHundred(1, Infinity, CALORIES_DECIMALS)).toThrow(RangeError);
    expect(() => perHundred(1, 60, -1)).toThrow(RangeError);
    expect(perHundred(0, 60, CALORIES_DECIMALS)).toBe(0);
  });

  it("stays exact for huge values (they are past every bound, but never wrongly rounded)", () => {
    expect(perHundred(1e12, 1, CALORIES_DECIMALS)).toBe(1e14);
    expect(perHundred(123456789.123, 3, GRAMS_DECIMALS)).toBe(4115226304.1);
  });
});
