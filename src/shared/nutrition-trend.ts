/**
 * Calorie and PFC trend (spec 7.7: the progress screen shows the daily calories and
 * PFC of the selected period with the target line in force on each day, B-041): the shape of
 * `GET /api/v1/food-days/trend` shared by the API (src/server/aggregates) and
 * the progress screen (src/features/progress).
 */

import { REQUIRED_NUTRIENT_KEYS } from "./foods";

/** The four nutrients that have a daily target (spec 7.6), in display order. */
export const TREND_NUTRIENTS = REQUIRED_NUTRIENT_KEYS;
export type TrendNutrient = (typeof TREND_NUTRIENTS)[number];

/** Default span (days, inclusive) and the longest allowed, the same as the body composition trend (B-030). */
export const NUTRITION_TREND_DEFAULT_DAYS = 30;
export const NUTRITION_TREND_MAX_DAYS = 3660;

export type TrendTargetValues = Record<TrendNutrient, number>;

/** A target set and the first day it is in force; it lasts until the next set's `effectiveFrom`. */
export type TrendTarget = TrendTargetValues & { effectiveFrom: string };

/**
 * A day's total of one nutrient: the sum of the known values, `null` when no
 * entry of the day has the value ("No data", spec 7.2: never 0), and
 * `complete: false` when some entry lacks it ("Known values only", spec 7.7).
 */
export type TrendTotal = { value: number | null; complete: boolean };

/**
 * One local date with at least one food entry and its totals. `target` is the
 * set in force that day, `null` when none was.
 */
export type NutritionTrendDay = {
  date: string;
  totals: Record<TrendNutrient, TrendTotal>;
  target: TrendTargetValues | null;
};

export type NutritionTrend = {
  from: string;
  to: string;
  /** Days with entries, oldest first; days without entries are absent (not 0). */
  days: NutritionTrendDay[];
  /**
   * The sets in force at some point of `from`..`to`, oldest first: the one in
   * force on `from` (its `effectiveFrom` may be earlier) and those starting
   * later in the period. Draws the target line for every day, recorded or not.
   */
  targets: TrendTarget[];
};
