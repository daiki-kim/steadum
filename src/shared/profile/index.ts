/**
 * Profile rules shared by the settings screen and `/api/v1/profile` (spec 4.3,
 * 10, 12.1). Pure, so screens can import them. The value sets and the activity
 * factor range mirror the CHECK constraints of `profiles`
 * (`src/server/db/tables/enums.ts`); tests/unit/profile keeps them in sync.
 * The other bounds are recorded in the design decisions (B-007).
 */

import { compareDate, isValidLocalDate } from "@/shared/time";

export { DEFAULT_TIME_ZONE, isOfferedTimeZone, offeredTimeZones, timeZoneChoices, utcOffsetLabel, type TimeZoneChoice } from "./time-zones";

export const LOCALES = ["ja", "en"] as const;
export type ProfileLocale = (typeof LOCALES)[number];

/** BMR calculation sex; `null` (not set) means BMR/TDEE are not calculated. */
export const BMR_SEXES = ["male", "female"] as const;
export type BmrSex = (typeof BMR_SEXES)[number];

/** cm, one decimal place (the column is numeric(5,1)). */
export const HEIGHT_CM_MIN = 50;
export const HEIGHT_CM_MAX = 250;

/** Two decimal places (the column is numeric(3,2)). */
export const ACTIVITY_FACTOR_MIN = 1.2;
export const ACTIVITY_FACTOR_MAX = 1.9;

export const BIRTH_DATE_MIN = "1900-01-01";

/** The profile as `/api/v1/profile` represents it. */
export type Profile = {
  locale: ProfileLocale;
  timezone: string;
  heightCm: number | null;
  birthDate: string | null;
  bmrSex: BmrSex | null;
  activityFactor: number | null;
  version: number;
};

function hasAtMostDecimals(value: number, places: number): boolean {
  if (!Number.isFinite(value)) return false;
  return new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(String(value));
}

export function isValidHeightCm(value: number): boolean {
  return hasAtMostDecimals(value, 1) && value >= HEIGHT_CM_MIN && value <= HEIGHT_CM_MAX;
}

export function isValidActivityFactor(value: number): boolean {
  return hasAtMostDecimals(value, 2) && value >= ACTIVITY_FACTOR_MIN && value <= ACTIVITY_FACTOR_MAX;
}

export type BirthDateProblem = "format" | "tooEarly" | "future";

/** Why `date` cannot be a birth date when it is `today` in the owner's time zone, or null. */
export function birthDateProblem(date: string, today: string): BirthDateProblem | null {
  if (!isValidLocalDate(date)) return "format";
  if (compareDate(date, BIRTH_DATE_MIN) < 0) return "tooEarly";
  if (compareDate(date, today) > 0) return "future";
  return null;
}

/**
 * A decimal typed into a text input: `null` when blank (clears the value),
 * the number for plain digits with an optional `.` fraction, else `"invalid"`.
 * Exponents, signs and `,` are refused rather than guessed at.
 */
export function parseDecimalInput(text: string): number | null | "invalid" {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return "invalid";
  return Number(trimmed);
}
