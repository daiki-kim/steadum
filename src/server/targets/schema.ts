import { z } from "zod";

import { versionField } from "@/server/http";

import type { nutritionTargets } from "@/server/db/schema";
import { PFC_PCT_MAX, PFC_PCT_MIN, PFC_TOTAL, pfcTotal } from "@/shared/nutrition-targets";
import { isValidLocalDate } from "@/shared/time";

/**
 * Bounds of a daily target set (spec 7.6). The kcal column is numeric(9,2),
 * so this also keeps it far inside the column range. Decision B-024.
 */
export const TARGET_CALORIES_MIN = 1;
export const TARGET_CALORIES_MAX = 20_000;

const percent = z.number().int().min(PFC_PCT_MIN).max(PFC_PCT_MAX);

/**
 * What a save sets (DESIGN-7): the kcal and the P/F/C shares in whole
 * percents; the grams are derived on the server (`gramsFromSplit`), never sent.
 * Unknown keys are refused, so a gram value, a target for sugar, fibre or
 * salt (which spec 7.6 does not allow) or an `effectiveFrom` (the server
 * always uses today) is a 422, not silently dropped.
 */
const targetShape = {
  calories: z.number().int().min(TARGET_CALORIES_MIN).max(TARGET_CALORIES_MAX),
  proteinPct: percent,
  fatPct: percent,
  carbPct: percent,
};

/** The shares must total 100; refused on the field `pfcTotal` (the editor's total line). */
const totalsHundred = (value: { proteinPct: number; fatPct: number; carbPct: number }, ctx: z.RefinementCtx) => {
  // Only once each share is itself valid: a bad share is reported on its own field, not as a total too.
  if (![value.proteinPct, value.fatPct, value.carbPct].every((pct) => percent.safeParse(pct).success)) return;
  if (pfcTotal(value) !== PFC_TOTAL) ctx.addIssue({ code: "custom", path: ["pfcTotal"], message: "The three percentages must total 100." });
};

export const targetValuesSchema = z.strictObject(targetShape).superRefine(totalsHundred);

export type TargetValues = z.output<typeof targetValuesSchema>;

/**
 * The body of `POST /api/v1/nutrition-targets`: the values plus `version`,
 * the version of today's set the edit is based on (`null` when no set starts
 * today). Required, so a client cannot skip the conflict check.
 */
export const saveTargetSchema = z
  .strictObject({
    ...targetShape,
    version: versionField.nullable(),
  })
  .superRefine(totalsHundred);

/** `?date=YYYY-MM-DD`; omitted means the owner's today. */
export const targetQuerySchema = z.object({
  date: z
    .string()
    .refine(isValidLocalDate, { error: "Must be a date in YYYY-MM-DD form." })
    .optional(),
});

export type NutritionTarget = {
  id: string;
  effectiveFrom: string;
  calories: number;
  proteinG: number;
  fatG: number;
  carbG: number;
  /** The split the grams were derived from; `null` for a set saved in grams only (shown as saved, spec 7.6). */
  proteinPct: number | null;
  fatPct: number | null;
  carbPct: number | null;
  version: number;
};

export function presentTarget(row: typeof nutritionTargets.$inferSelect): NutritionTarget {
  return {
    id: row.id,
    effectiveFrom: row.effectiveFrom,
    calories: row.calories,
    proteinG: row.proteinG,
    fatG: row.fatG,
    carbG: row.carbG,
    proteinPct: row.proteinPct,
    fatPct: row.fatPct,
    carbPct: row.carbPct,
    version: row.version,
  };
}
