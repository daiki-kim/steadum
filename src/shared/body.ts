/**
 * Body composition records (spec 8): bounds and shapes shared by the API
 * (src/server/body) and the screens (src/features/body), so both check input
 * against the same ranges. Decision B-030.
 */

/** Weight in kg: 1–500, at most 2 decimal places (the column is numeric(7,3)). */
export const WEIGHT_KG_MIN = 1;
export const WEIGHT_KG_MAX = 500;
export const WEIGHT_DECIMALS = 2;

/** Body fat percentage in %: 1–80, at most 1 decimal place (the column is numeric(4,1)). */
export const BODY_FAT_MIN = 1;
export const BODY_FAT_MAX = 80;
export const BODY_FAT_DECIMALS = 1;

/** `GET /api/v1/body-records?limit=`: default and largest page. */
export const BODY_LIST_LIMIT_DEFAULT = 60;
export const BODY_LIST_LIMIT_MAX = 200;

/** `GET /api/v1/body-records/trend`: default span (days, inclusive) and the longest allowed. */
export const TREND_DEFAULT_DAYS = 30;
export const TREND_MAX_DAYS = 3660;

/** Whether `value` is a finite, non-negative number with at most `places` decimal places. */
export function hasAtMostDecimals(value: number, places: number): boolean {
  return new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(String(value));
}

/** One day's record as the API returns it. `date` is the owner's local date. */
export type BodyRecord = {
  date: string;
  weightKg: number;
  /** `null` when body fat percentage was not entered. */
  bodyFatPercent: number | null;
  version: number;
};

/** `GET /api/v1/body-records`: newest first; `today` is the owner's local date. */
export type BodyRecordList = { today: string; items: BodyRecord[]; hasMore: boolean };

export type TrendPoint = { date: string; value: number };

/** Start, latest and change of one series in the period (spec 8.2); `null` when the period has no value. */
export type TrendSummary = { start: TrendPoint; latest: TrendPoint; change: number } | null;

/** `GET /api/v1/body-records/trend`. Points are oldest first; days without a record are absent. */
export type BodyTrend = {
  from: string;
  to: string;
  points: Array<{ date: string; weightKg: number; bodyFatPercent: number | null }>;
  weight: TrendSummary;
  bodyFat: TrendSummary;
};
