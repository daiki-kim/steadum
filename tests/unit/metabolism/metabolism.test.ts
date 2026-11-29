import { describe, expect, it } from "vitest";

import { ageOn, computeMetabolism, type MetabolismInput } from "@/shared/metabolism";

const complete: MetabolismInput = {
  weightKg: 70,
  heightCm: 175,
  birthDate: "1990-06-15",
  bmrSex: "male",
  activityFactor: 1.55,
  today: "2026-11-28",
};

describe("ageOn (満年齢 in the owner's today)", () => {
  it("adds the year on the birthday itself, not the day before", () => {
    expect(ageOn("1990-06-15", "2026-06-14")).toBe(35);
    expect(ageOn("1990-06-15", "2026-06-15")).toBe(36);
    expect(ageOn("1990-06-15", "2026-06-16")).toBe(36);
  });

  it("counts a 2/29 birthday from 3/1 in common years and from 2/29 in leap years", () => {
    expect(ageOn("2000-02-29", "2027-02-28")).toBe(26);
    expect(ageOn("2000-02-29", "2027-03-01")).toBe(27);
    expect(ageOn("2000-02-29", "2028-02-28")).toBe(27);
    expect(ageOn("2000-02-29", "2028-02-29")).toBe(28);
  });

  it("is 0 on the day of birth and across a year end", () => {
    expect(ageOn("2026-11-28", "2026-11-28")).toBe(0);
    expect(ageOn("1999-12-31", "2026-01-01")).toBe(26);
    expect(ageOn("1999-12-31", "2026-12-31")).toBe(27);
  });
});

describe("computeMetabolism (spec 10: Mifflin–St Jeor)", () => {
  it("male: 10w + 6.25h − 5a + 5, TDEE = BMR × factor, rounded to whole kcal", () => {
    // 700 + 1093.75 − 180 + 5 = 1618.75 → 1619; × 1.55 = 2509.0625 → 2509
    expect(computeMetabolism(complete)).toEqual({ ageYears: 36, bmr: 1619, tdee: 2509, missing: [] });
  });

  it("female: 10w + 6.25h − 5a − 161", () => {
    // 600 + 1012.5 − 150 − 161 = 1301.5 → 1302; TDEE from the unrounded BMR: × 1.2 = 1561.8 → 1562
    const result = computeMetabolism({ weightKg: 60, heightCm: 162, birthDate: "1996-01-01", bmrSex: "female", activityFactor: 1.2, today: "2026-11-28" });
    expect(result).toEqual({ ageYears: 30, bmr: 1302, tdee: 1562, missing: [] });
  });

  it("uses the age on the owner's today: the birthday changes the BMR by 5 kcal", () => {
    const before = computeMetabolism({ ...complete, today: "2026-06-14" });
    const on = computeMetabolism({ ...complete, today: "2026-06-15" });
    expect(before.ageYears).toBe(35);
    expect(on.ageYears).toBe(36);
    expect(before.bmr! - on.bmr!).toBe(5);
  });

  it("follows the weight it is given (a corrected latest record changes BMR and TDEE)", () => {
    const heavier = computeMetabolism({ ...complete, weightKg: 72.4 });
    // +2.4 kg → +24 kcal BMR: 1642.75 → 1643; × 1.55 = 2546.2625 → 2546
    expect(heavier).toMatchObject({ bmr: 1643, tdee: 2546 });
  });

  it.each([
    ["bmrSex", { bmrSex: null }],
    ["heightCm", { heightCm: null }],
    ["birthDate", { birthDate: null }],
    ["weightKg", { weightKg: null }],
  ] as const)("does not calculate BMR or TDEE without %s, and names it", (key, change) => {
    expect(computeMetabolism({ ...complete, ...change })).toEqual({ ageYears: key === "birthDate" ? null : 36, bmr: null, tdee: null, missing: [key] });
  });

  it("gives BMR but not TDEE without the activity factor (BMR does not use it)", () => {
    expect(computeMetabolism({ ...complete, activityFactor: null })).toEqual({ ageYears: 36, bmr: 1619, tdee: null, missing: ["activityFactor"] });
  });

  it("lists every missing input in the settings order, then 体重", () => {
    const result = computeMetabolism({ weightKg: null, heightCm: null, birthDate: null, bmrSex: null, activityFactor: null, today: "2026-11-28" });
    expect(result).toEqual({ ageYears: null, bmr: null, tdee: null, missing: ["heightCm", "birthDate", "bmrSex", "activityFactor", "weightKg"] });
  });

  it("does not show a BMR of zero or below (extreme but valid inputs)", () => {
    const result = computeMetabolism({ weightKg: 1, heightCm: 50, birthDate: "1900-01-01", bmrSex: "female", activityFactor: 1.9, today: "2026-11-28" });
    expect(result).toEqual({ ageYears: 126, bmr: null, tdee: null, missing: [], implausible: true });
  });
});
