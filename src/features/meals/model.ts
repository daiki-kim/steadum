/**
 * Pure logic of the meals screens (spec 7.3–7.7, B-022): day URLs, the
 * slot a new food goes to by default, target progress, the logged snapshot
 * as a pickable food (for corrections), correction bodies, and the daily
 * target form. No React here, so it is unit-tested directly.
 */
import { parseAmount, type Food } from "@/shared/foods";
import type { DayTarget, FoodEntry, Meal } from "@/shared/nutrition";
import {
  DEFAULT_PFC_SPLIT,
  GRAMS_KEY_OF,
  gramsFromSplit,
  PFC_PCT_KEYS,
  PFC_PCT_MAX,
  PFC_PCT_MIN,
  PFC_TOTAL,
  pfcTotal,
  splitFromGrams,
  type PfcPctKey,
  type PfcSplit,
} from "@/shared/nutrition-targets";


export const MEALS_HREF = "/meals";
export const TARGETS_HREF = "/meals/targets";

/** `/meals` (today) or `/meals/<date>`. */
export function mealsHref(date?: string): string {
  return date ? `${MEALS_HREF}/${date}` : MEALS_HREF;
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
export function entryAsFood(entry: FoodEntry, live: (Pick<Food, "servings" | "common"> & Partial<Pick<Food, "origin">>) | null = null): Food {
  return {
    ...entry.basis,
    id: entry.foodId ?? entry.id,
    name: entry.name,
    nameEn: entry.nameEn,
    kind: null,
    // Like `common`, known only from the live food; a food no longer readable reads as the user's.
    origin: live?.origin ?? "user",
    // The snapshot's sources, so the preview's 算出 tag and citation follow the values shown (FOOD-15).
    sources: entry.sources,
    baseUnit: entry.unit,
    servings: live?.servings ?? [],
    // Whether it is a common food is known only from the live food (an entry does not record it).
    common: live?.common ?? false,
    archived: false,
    version: 0,
  };
}

/**
 * What a correction can change (spec 7.4): amount, slot and day; `servingId` is the candidate a new amount
 * came from (FOOD-14), so the server can mark an estimated portion's grams.
 */
export type Correction = { quantity: number; meal: Meal; localDate: string; servingId?: string };

export function correctionOf(entry: FoodEntry): Correction {
  return { quantity: entry.quantity, meal: entry.meal, localDate: entry.localDate };
}

/** `PATCH /api/v1/food-entries/[id]`: the version and the changed values only; `null` when nothing changed. */
export function correctionBody(entry: FoodEntry, correction: Correction): ({ version: number } & Partial<Correction>) | null {
  const changes: Partial<Correction> = {};
  // A portion taken on a record typed at the same grams is a change too: the record gets 約 (FOOD-14).
  if (correction.quantity !== entry.quantity || (correction.servingId !== undefined && !entry.portionEstimate)) {
    changes.quantity = correction.quantity;
    if (correction.servingId !== undefined) changes.servingId = correction.servingId;
  }
  if (correction.meal !== entry.meal) changes.meal = correction.meal;
  if (correction.localDate !== entry.localDate) changes.localDate = correction.localDate;
  return Object.keys(changes).length === 0 ? null : { version: entry.version, ...changes };
}

// --- daily target (spec 7.6, B-024 bounds, DESIGN-7 split) ---

/** The values a target shows (kcal and grams, as stored). */
export const TARGET_KEYS = ["calories", "proteinG", "fatG", "carbG"] as const;
export type TargetKey = (typeof TARGET_KEYS)[number];

/** What the editor takes: the kcal and the three whole-percent shares (the grams are derived). */
export const TARGET_DRAFT_KEYS = ["calories", ...PFC_PCT_KEYS] as const;
export type TargetDraftKey = (typeof TARGET_DRAFT_KEYS)[number];
export type TargetDraft = Record<TargetDraftKey, string>;
export type TargetError = "required" | "invalid" | "min" | "max" | "decimals" | "percent";
/** Field errors, plus `pfcTotal` when every share is valid but they do not total 100. */
export type TargetDraftErrors = Partial<Record<TargetDraftKey, TargetError>> & { pfcTotal?: "total" };

/** Same as `src/server/targets/schema.ts` (decisions B-024). */
export const TARGET_CALORIES_MIN = 1;
export const TARGET_CALORIES_MAX = 20_000;

const splitDraft = (split: PfcSplit) => ({ proteinPct: String(split.proteinPct), fatPct: String(split.fatPct), carbPct: String(split.carbPct) });

/**
 * Where the editor starts (DESIGN-7): no set → empty kcal and P 20 / F 25 / C 55;
 * a set saved with percentages → its kcal and percents; a set saved in grams
 * only → its kcal and the energy shares of its grams (the set is not changed
 * until the user saves).
 */
export function targetDraftOf(target: DayTarget | null): TargetDraft {
  if (!target) return { calories: "", ...splitDraft(DEFAULT_PFC_SPLIT) };
  const { proteinPct, fatPct, carbPct } = target;
  const split = proteinPct !== null && fatPct !== null && carbPct !== null ? { proteinPct, fatPct, carbPct } : splitFromGrams(target);
  return { calories: String(target.calories), ...splitDraft(split) };
}

function caloriesError(text: string): TargetError | null {
  if (text.trim() === "") return "required";
  const value = parseAmount(text);
  if (value === null) return "invalid";
  if (!Number.isInteger(value)) return "decimals";
  if (value < TARGET_CALORIES_MIN) return "min";
  if (value > TARGET_CALORIES_MAX) return "max";
  return null;
}

/** A whole percent 0–100, or `null` when the text is not one. */
function percentOf(text: string): number | null {
  const value = parseAmount(text);
  return value !== null && Number.isInteger(value) && value >= PFC_PCT_MIN && value <= PFC_PCT_MAX ? value : null;
}

function percentError(text: string): TargetError | null {
  if (text.trim() === "") return "required";
  return percentOf(text) === null ? "percent" : null;
}

/** The kcal when it is a valid target, else `null`. */
function caloriesOf(draft: TargetDraft): number | null {
  return caloriesError(draft.calories) === null ? parseAmount(draft.calories) : null;
}

export function validateTargetDraft(draft: TargetDraft): TargetDraftErrors {
  const errors: TargetDraftErrors = {};
  const calories = caloriesError(draft.calories);
  if (calories) errors.calories = calories;
  for (const key of PFC_PCT_KEYS) {
    const error = percentError(draft[key]);
    if (error) errors[key] = error;
  }
  const split = draftSplit(draft);
  if (split && pfcTotal(split) !== PFC_TOTAL) errors.pfcTotal = "total";
  return errors;
}

/** The three shares when each is a valid whole percent, else `null`. */
export function draftSplit(draft: TargetDraft): PfcSplit | null {
  const [proteinPct, fatPct, carbPct] = PFC_PCT_KEYS.map((key) => percentOf(draft[key]));
  return proteinPct != null && fatPct != null && carbPct != null ? { proteinPct, fatPct, carbPct } : null;
}

/** The total the editor shows while typing: the valid shares added (an invalid or empty one counts 0). */
export function draftTotal(draft: TargetDraft): number {
  return PFC_PCT_KEYS.reduce((sum, key) => sum + (percentOf(draft[key]) ?? 0), 0);
}

/** The grams each row shows (`gramsFromSplit`, the server's rule); `null` while the kcal or that share is not valid. */
export function previewGrams(draft: TargetDraft): Record<PfcPctKey, number | null> {
  const calories = caloriesOf(draft);
  const preview = {} as Record<PfcPctKey, number | null>;
  for (const key of PFC_PCT_KEYS) {
    const pct = percentOf(draft[key]);
    preview[key] = calories === null || pct === null ? null : gramsFromSplit(calories, { proteinPct: 0, fatPct: 0, carbPct: 0, [key]: pct })[GRAMS_KEY_OF[key]];
  }
  return preview;
}

/** `POST /api/v1/nutrition-targets`. Call after `validateTargetDraft` found nothing. */
export function targetBody(draft: TargetDraft, version: number | null) {
  return {
    calories: parseAmount(draft.calories) ?? 0,
    proteinPct: percentOf(draft.proteinPct) ?? 0,
    fatPct: percentOf(draft.fatPct) ?? 0,
    carbPct: percentOf(draft.carbPct) ?? 0,
    version,
  };
}

/** The kcal and grams a draft would save, for the conflict choice's summary; `null` when it cannot be saved. */
export function draftValues(draft: TargetDraft): Pick<DayTarget, TargetKey> | null {
  const calories = caloriesOf(draft);
  const split = draftSplit(draft);
  if (calories === null || split === null) return null;
  return { calories, ...gramsFromSplit(calories, split) };
}

/** The version of the set that starts today (what a save replaces), or `null` (a save starts a new set). */
export function todaysSetVersion(sets: readonly Pick<DayTarget, "effectiveFrom" | "version">[], today: string): number | null {
  return sets.find((set) => set.effectiveFrom === today)?.version ?? null;
}
