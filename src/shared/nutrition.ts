/**
 * Meal logging vocabulary and arithmetic shared by the API (`src/server/meals`)
 * and the screens (spec 7.3, 7.4, 7.7). Nothing here imports server code, so
 * client components can use it; the food picker's preview and the stored
 * snapshot come from the same `scaleNutrients`.
 *
 * Bounds: see B-021.
 */

import { CALORIES_DECIMALS, GRAMS_DECIMALS, NUTRIENT_KEYS, type FoodBaseUnit, type NutrientKey, type Nutrients, type NutrientSources } from "./foods";

/** The fixed meal slots in display order (spec 7.4). Same values as the `food_entries.meal` CHECK. */
export const MEALS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type Meal = (typeof MEALS)[number];

/**
 * The meal slot an add starts on when the user has not picked one, by the
 * hour of the owner's day: 4–9 breakfast, 10–15 lunch, 16–21 dinner, otherwise snack. One
 * rule for "Add food" (B-022) and "Add from a menu" (B-023); only a
 * default, the dialogs let the user change it.
 */
export function defaultMealAt(hour: number): Meal {
  if (hour >= 4 && hour < 10) return "breakfast";
  if (hour >= 10 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 22) return "dinner";
  return "snack";
}

/** `defaultMealAt` for the hour of `now` in `timeZone` (the owner's, not the device's). */
export function defaultMealFor(now: Date, timeZone: string): Meal {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(now)) % 24;
  return defaultMealAt(hour);
}

/** An entry's amount is > 0 and at most this, in the food's base unit (numeric(10,3)). */
export const ENTRY_QUANTITY_MAX = 100_000;
export const ENTRY_QUANTITY_DECIMALS = 3;

/** Decimal places each nutrient is kept to (the column scales: kcal numeric(9,2), grams numeric(9,3)). */
export const NUTRIENT_DECIMALS: Record<NutrientKey, number> = {
  calories: CALORIES_DECIMALS,
  proteinG: GRAMS_DECIMALS,
  fatG: GRAMS_DECIMALS,
  carbG: GRAMS_DECIMALS,
  sugarG: GRAMS_DECIMALS,
  fiberG: GRAMS_DECIMALS,
  saltG: GRAMS_DECIMALS,
};

/**
 * `value` as an integer count of `10^-places` units, read from its decimal
 * spelling so `1.005` is 1005 thousandths, not the 1004.999… its binary form
 * would give when multiplied. Values with more places are rounded half up.
 */
function toUnits(value: number, places: number): number {
  const text = String(value);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return Math.round(value * 10 ** places);
  const whole = match[1]!;
  const fraction = match[2] ?? "";
  const kept = (fraction + "0".repeat(places)).slice(0, places);
  const units = Number(whole + kept);
  const next = fraction.charAt(places);
  return next !== "" && next >= "5" ? units + 1 : units;
}

/** Half-up integer division of non-negative integers (Postgres numeric rounds half away from zero). */
function divideRounded(numerator: number, denominator: number): number {
  return Math.floor((numerator + Math.floor(denominator / 2)) / denominator);
}

/**
 * The nutrients of `quantity` g/ml of a food whose per-100 values are `basis`:
 * `value × quantity / 100` (spec 7.3, 17.2), rounded half up to the column
 * scale. A missing value stays `null` and is never treated as 0 (spec 7.2).
 * Computed in integers, so the result is exact for the values the columns hold.
 */
export function scaleNutrients(basis: Nutrients, quantity: number): Nutrients {
  const quantityUnits = toUnits(quantity, ENTRY_QUANTITY_DECIMALS);
  const result = {} as Nutrients;
  for (const key of NUTRIENT_KEYS) {
    const value = basis[key];
    if (value === null) {
      result[key] = null;
      continue;
    }
    const places = NUTRIENT_DECIMALS[key];
    // value·10^p × quantity·10^3 / 100 = result·10^(p+5) → result·10^p after dividing by 10^5.
    const units = divideRounded(toUnits(value, places) * quantityUnits, 100_000);
    result[key] = units / 10 ** places;
  }
  return result;
}

/**
 * A total of one nutrient (spec 7.2, 7.7): `value` adds only the known ones,
 * and is `null` ("No data", never 0) when no item has the value at all;
 * `complete` is false when some item lacks it ("Known values only"). The same shape
 * as the trend's day totals (B-041).
 */
export type NutrientTotal = { value: number | null; complete: boolean };
export type NutrientTotals = Record<NutrientKey, NutrientTotal>;

/** Totals of `items` per nutrient. No items is 0 and complete; items that all lack a value total `null`. */
export function sumNutrients(items: readonly Nutrients[]): NutrientTotals {
  const totals = {} as NutrientTotals;
  for (const key of NUTRIENT_KEYS) {
    const places = NUTRIENT_DECIMALS[key];
    let units = 0;
    let known = 0;
    for (const item of items) {
      const value = item[key];
      if (value === null) continue;
      units += toUnits(value, places);
      known += 1;
    }
    const complete = known === items.length;
    totals[key] = { value: known === 0 && !complete ? null : units / 10 ** places, complete };
  }
  return totals;
}

/**
 * One logged food as `/api/v1/food-entries` and `/api/v1/food-days` return it.
 * Everything but `foodId` is a snapshot taken when it was logged (spec 7.4):
 * the nutrients are for `quantity`, `basis` is the food's per-100 values then.
 */
export type FoodEntry = Nutrients & {
  id: string;
  localDate: string;
  meal: Meal;
  /** The food it was logged from; `null` once that food no longer exists. */
  foodId: string | null;
  name: string;
  /** English name of a common food; `null` for the user's own. */
  nameEn: string | null;
  unit: FoodBaseUnit;
  quantity: number;
  basis: Nutrients;
  /** The food's value sources when it was logged (FOOD-15); all `null` on entries logged before. */
  sources: NutrientSources;
  /** The amount is an estimated portion's grams (「約」, FOOD-14): logged from a common food's candidate at its quantity. */
  portionEstimate: boolean;
  /** The values are Steadum's estimate (「目安」, FOOD-16): logged from a recipe dish. Kept through corrections. */
  estimateSnapshot: boolean;
  version: number;
};

/** The daily target in force on a day (spec 7.6), as `/api/v1/nutrition-targets` returns it. */
export type DayTarget = {
  id: string;
  effectiveFrom: string;
  calories: number;
  proteinG: number;
  fatG: number;
  carbG: number;
  /** The split the grams were derived from (DESIGN-7); `null` for a set saved in grams only. */
  proteinPct: number | null;
  fatPct: number | null;
  carbPct: number | null;
  version: number;
};

/** `GET /api/v1/food-days/[date]`: every meal slot in order (empty ones included), the day's totals and target. */
export type FoodDay = {
  date: string;
  meals: { meal: Meal; entries: FoodEntry[]; totals: NutrientTotals }[];
  totals: NutrientTotals;
  /** `null` when no target set was in force that day. */
  target: DayTarget | null;
};
