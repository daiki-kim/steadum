/**
 * BMR and TDEE reference values (spec 10): pure, so the settings screen computes them from
 * the profile and the latest weight without an API of its own. Rules (age,
 * rounding, what is missing) were decided in B-032.
 */

import type { BmrSex } from "@/shared/profile";

export type MetabolismInput = {
  /** The latest weight (the newest body composition record), or `null` without one. */
  weightKg: number | null;
  heightCm: number | null;
  /** A local date `YYYY-MM-DD`. */
  birthDate: string | null;
  bmrSex: BmrSex | null;
  activityFactor: number | null;
  /** Today in the owner's time zone (`YYYY-MM-DD`); the age is counted on this day. */
  today: string;
};

/** An input BMR/TDEE needs, in the order the screen lists it (settings fields, then weight). */
export const METABOLISM_INPUTS = ["heightCm", "birthDate", "bmrSex", "activityFactor", "weightKg"] as const;
export type MetabolismInputKey = (typeof METABOLISM_INPUTS)[number];

export type Metabolism = {
  /** Age in full years on `today`, or `null` without a birth date. */
  ageYears: number | null;
  /** kcal/day, whole numbers; `null` when not calculated. */
  bmr: number | null;
  tdee: number | null;
  /** Inputs that are not set; empty when both values are shown. */
  missing: MetabolismInputKey[];
  /** Every input is set but the formula gives 0 kcal or less (extreme yet valid values). */
  implausible?: true;
};

const parts = (date: string) => date.split("-").map(Number) as [number, number, number];

/**
 * Age in full years: the year is added on the birthday itself. A 2/29 birthday is
 * reached on 3/1 in common years (month/day compared as a pair).
 */
export function ageOn(birthDate: string, today: string): number {
  const [by, bm, bd] = parts(birthDate);
  const [ty, tm, td] = parts(today);
  const reached = tm > bm || (tm === bm && td >= bd);
  return ty - by - (reached ? 0 : 1);
}

/** Half up to a whole kcal, after shedding binary noise (1301.4999… → 1301.5 → 1302). */
const kcal = (value: number) => Math.round(Number(value.toFixed(6)));

export function computeMetabolism(input: MetabolismInput): Metabolism {
  const missing = METABOLISM_INPUTS.filter((key) => input[key] === null);
  const ageYears = input.birthDate === null ? null : ageOn(input.birthDate, input.today);
  const { weightKg, heightCm, bmrSex, activityFactor } = input;
  if (weightKg === null || heightCm === null || ageYears === null || bmrSex === null) {
    return { ageYears, bmr: null, tdee: null, missing };
  }
  const raw = 10 * weightKg + 6.25 * heightCm - 5 * ageYears + (bmrSex === "male" ? 5 : -161);
  if (raw <= 0) return { ageYears, bmr: null, tdee: null, missing, implausible: true };
  return {
    ageYears,
    bmr: kcal(raw),
    // From the unrounded BMR, so TDEE is not rounded twice.
    tdee: activityFactor === null ? null : kcal(raw * activityFactor),
    missing,
  };
}
