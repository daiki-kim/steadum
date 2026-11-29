/**
 * Pure logic of the meals screens (spec 7.3–7.7, B-022): day URLs and
 * navigation, the slot a new food goes to by default, target progress, the
 * logged snapshot as a pickable food (for corrections), correction bodies, and
 * the daily target form. No React here, so it is unit-tested directly.
 */
import { parseAmount, type Food } from "@/shared/foods";
import type { DayTarget, FoodEntry, Meal } from "@/shared/nutrition";
import { addDays, compareDate } from "@/shared/time";


export const MEALS_HREF = "/meals";
export const TARGETS_HREF = "/meals/targets";

/** `/meals` (today) or `/meals/<date>`. */
export function mealsHref(date?: string): string {
  return date ? `${MEALS_HREF}/${date}` : MEALS_HREF;
}

export type DayNavigation = {
  previous: string;
  /** `null` on today and after: a future day takes no records (spec 7.4). */
  next: string | null;
  isToday: boolean;
  isFuture: boolean;
};

export function dayNavigation(date: string, today: string): DayNavigation {
  const order = compareDate(date, today);
  return { previous: addDays(date, -1), next: order < 0 ? addDays(date, 1) : null, isToday: order === 0, isFuture: order > 0 };
}

/**
 * Share of the target in whole percent and the bar's width (capped at 100).
 * `null` for a 0 target, and for a total no entry has ("No data" is not 0 %).
 */
export function progressOf(value: number | null, target: number): { percent: number; bar: number } | null {
  if (value === null || target <= 0) return null;
  const percent = Math.round((value / target) * 100);
  return { percent, bar: Math.min(100, Math.max(0, percent)) };
}

/**
 * A logged entry as a food the picker can show for a correction: the
 * snapshot (name, unit, per-100 basis), so the preview is computed exactly as
 * the server recomputes the correction (spec 7.4: later catalog changes do not
 * apply). The live food's candidates (and common flag) are used when it is still readable.
 */
export function entryAsFood(entry: FoodEntry, live: Pick<Food, "servings" | "common"> | null = null): Food {
  return {
    ...entry.basis,
    id: entry.foodId ?? entry.id,
    name: entry.name,
    nameEn: entry.nameEn,
    kind: null,
    baseUnit: entry.unit,
    servings: live?.servings ?? [],
    // Whether it is a common food is known only from the live food (an entry does not record it).
    common: live?.common ?? false,
    archived: false,
    version: 0,
  };
}

/** What a correction can change (spec 7.4): amount, slot and day. */
export type Correction = { quantity: number; meal: Meal; localDate: string };

export function correctionOf(entry: FoodEntry): Correction {
  return { quantity: entry.quantity, meal: entry.meal, localDate: entry.localDate };
}

/** `PATCH /api/v1/food-entries/[id]`: the version and the changed values only; `null` when nothing changed. */
export function correctionBody(entry: FoodEntry, correction: Correction): ({ version: number } & Partial<Correction>) | null {
  const changes: Partial<Correction> = {};
  if (correction.quantity !== entry.quantity) changes.quantity = correction.quantity;
  if (correction.meal !== entry.meal) changes.meal = correction.meal;
  if (correction.localDate !== entry.localDate) changes.localDate = correction.localDate;
  return Object.keys(changes).length === 0 ? null : { version: entry.version, ...changes };
}

// --- daily target (spec 7.6, B-024 bounds) ---

export const TARGET_KEYS = ["calories", "proteinG", "fatG", "carbG"] as const;
export type TargetKey = (typeof TARGET_KEYS)[number];
export type TargetDraft = Record<TargetKey, string>;
export type TargetError = "required" | "invalid" | "min" | "max" | "decimals";

/** Same as `src/server/targets/schema.ts` (decisions B-024). */
export const TARGET_CALORIES_MIN = 1;
export const TARGET_CALORIES_MAX = 20_000;
export const TARGET_GRAMS_MAX = 2_000;

export const EMPTY_TARGET_DRAFT: TargetDraft = { calories: "", proteinG: "", fatG: "", carbG: "" };

export function targetDraftOf(target: DayTarget | Pick<DayTarget, TargetKey> | null): TargetDraft {
  if (!target) return EMPTY_TARGET_DRAFT;
  return { calories: String(target.calories), proteinG: String(target.proteinG), fatG: String(target.fatG), carbG: String(target.carbG) };
}

function targetError(key: TargetKey, text: string): TargetError | null {
  if (text.trim() === "") return "required";
  const value = parseAmount(text);
  if (value === null) return "invalid";
  if (key === "calories") {
    if (!Number.isInteger(value)) return "decimals";
    if (value < TARGET_CALORIES_MIN) return "min";
    if (value > TARGET_CALORIES_MAX) return "max";
    return null;
  }
  if (value > TARGET_GRAMS_MAX) return "max";
  if (!/^\d+(\.\d)?$/.test(String(value))) return "decimals";
  return null;
}

export function validateTargetDraft(draft: TargetDraft): Partial<Record<TargetKey, TargetError>> {
  const errors: Partial<Record<TargetKey, TargetError>> = {};
  for (const key of TARGET_KEYS) {
    const error = targetError(key, draft[key]);
    if (error) errors[key] = error;
  }
  return errors;
}

/** `POST /api/v1/nutrition-targets`. Call after `validateTargetDraft` found nothing. */
export function targetBody(draft: TargetDraft, version: number | null) {
  return {
    calories: parseAmount(draft.calories) ?? 0,
    proteinG: parseAmount(draft.proteinG) ?? 0,
    fatG: parseAmount(draft.fatG) ?? 0,
    carbG: parseAmount(draft.carbG) ?? 0,
    version,
  };
}

/** The version of the set that starts today (what a save replaces), or `null` (a save starts a new set). */
export function todaysSetVersion(sets: readonly Pick<DayTarget, "effectiveFrom" | "version">[], today: string): number | null {
  return sets.find((set) => set.effectiveFrom === today)?.version ?? null;
}
