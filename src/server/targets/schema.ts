import { z } from "zod";

import { versionField } from "@/server/http";

import type { nutritionTargets } from "@/server/db/schema";
import { isValidLocalDate } from "@/shared/time";

/**
 * Bounds of a daily target set (spec 7.6). The columns are numeric(9,2) /
 * numeric(9,3), so these also keep every value far inside the column range.
 * Decision B-024.
 */
export const TARGET_CALORIES_MIN = 1;
export const TARGET_CALORIES_MAX = 20_000;
export const TARGET_GRAMS_MAX = 2_000;

/** A gram value with at most one decimal place (`10.25` is refused, not rounded). */
const ONE_DECIMAL = /^\d+(\.\d)?$/;

const grams = z
  .number()
  .min(0)
  .max(TARGET_GRAMS_MAX)
  .refine((value) => ONE_DECIMAL.test(String(value)), { error: "Must have at most one decimal place." });

/**
 * The body of a save: exactly the four values. Unknown keys are refused, so
 * a target for sugar, fibre or salt (which spec 7.6 does not allow) or an
 * `effectiveFrom` (the server always uses today) is a 422, not silently dropped.
 */
export const targetValuesSchema = z.strictObject({
  calories: z.number().int().min(TARGET_CALORIES_MIN).max(TARGET_CALORIES_MAX),
  proteinG: grams,
  fatG: grams,
  carbG: grams,
});

export type TargetValues = z.output<typeof targetValuesSchema>;

/**
 * The body of `POST /api/v1/nutrition-targets`: the four values plus
 * `version`, the version of today's set the edit is based on (`null` when no
 * set starts today). Required, so a client cannot skip the conflict check.
 */
export const saveTargetSchema = z.strictObject({
  ...targetValuesSchema.shape,
  version: versionField.nullable(),
});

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
    version: row.version,
  };
}
