import { z } from "zod";

import { idParam, queryInt, versionField } from "@/server/http";
import {
  CALORIES_DECIMALS,
  FOOD_BASE_UNITS,
  FOOD_CALORIES_MAX,
  FOOD_GRAMS_MAX,
  FOOD_LIST_LIMIT_MAX,
  FOOD_NAME_MAX,
  FOOD_SEARCH_MAX,
  GRAM_NUTRIENT_KEYS,
  GRAMS_DECIMALS,
  hasAtMostDecimals,
  SERVING_KINDS,
  SERVING_LABEL_MAX,
  SERVING_QUANTITY_DECIMALS,
  SERVING_QUANTITY_MAX,
  SERVINGS_PER_FOOD_MAX,
  type FoodBaseUnit,
} from "@/shared/foods";

function decimalNumber(max: number, places: number) {
  return z
    .number()
    .min(0)
    .max(max)
    .refine((value) => hasAtMostDecimals(value, places), { error: `Must have at most ${places} decimal places.` });
}

const calories = decimalNumber(FOOD_CALORIES_MAX, CALORIES_DECIMALS);
/** The widest gram bound (ml); the per-unit bound is checked by `gramLimitErrors`. */
const grams = decimalNumber(Math.max(...Object.values(FOOD_GRAMS_MAX)), GRAMS_DECIMALS);

const name = z
  .string()
  .trim()
  .min(1, { error: "Must not be blank." })
  .max(FOOD_NAME_MAX, { error: `Must be at most ${FOOD_NAME_MAX} characters.` });

const baseUnit = z.enum(FOOD_BASE_UNITS);

/** One conversion candidate (spec 7.3), in the food's base unit. */
export const servingSchema = z.strictObject({
  kind: z.enum(SERVING_KINDS),
  label: z
    .string()
    .trim()
    .min(1, { error: "Must not be blank." })
    .max(SERVING_LABEL_MAX, { error: `Must be at most ${SERVING_LABEL_MAX} characters.` }),
  quantity: z
    .number()
    .positive()
    .max(SERVING_QUANTITY_MAX)
    .refine((value) => hasAtMostDecimals(value, SERVING_QUANTITY_DECIMALS), {
      error: `Must have at most ${SERVING_QUANTITY_DECIMALS} decimal places.`,
    }),
});

export type ServingInput = z.output<typeof servingSchema>;

/**
 * `POST /api/v1/foods`. Calories and PFC are required, sugar / fiber / salt
 * optional (omitted or `null` = no data). Strict: the owner, a catalog slug,
 * `nameEn`, `kind` (common catalog only) and `archived` cannot be set.
 */
export const createFoodSchema = z
  .strictObject({
    name,
    baseUnit,
    calories,
    proteinG: grams,
    fatG: grams,
    carbG: grams,
    sugarG: grams.nullable().optional(),
    fiberG: grams.nullable().optional(),
    saltG: grams.nullable().optional(),
    servings: z.array(servingSchema).max(SERVINGS_PER_FOOD_MAX).default([]),
  })
  .superRefine((food, ctx) => {
    for (const [path, message] of Object.entries(gramLimitErrors(food, food.baseUnit))) {
      ctx.addIssue({ code: "custom", path: [path], message });
    }
  });

/**
 * `PATCH /api/v1/foods/[id]`. Omitted keys keep their value; `null` clears an
 * optional nutrient (the required four cannot be cleared). `baseUnit` may be
 * resent unchanged but never changed (legacy decision). `archived` archives
 * (`true`) or restores (`false`). `version` is the version the edit is based on.
 */
export const updateFoodSchema = z.strictObject({
  version: versionField,
  name: name.optional(),
  baseUnit: baseUnit.optional(),
  calories: calories.optional(),
  proteinG: grams.optional(),
  fatG: grams.optional(),
  carbG: grams.optional(),
  sugarG: grams.nullable().optional(),
  fiberG: grams.nullable().optional(),
  saltG: grams.nullable().optional(),
  archived: z.boolean().optional(),
});

export type CreateFood = z.output<typeof createFoodSchema>;
export type UpdateFood = z.output<typeof updateFoodSchema>;

/** Field errors for gram nutrients above the bound of `unit` (100 g per 100 g, 200 g per 100 ml). */
export function gramLimitErrors(values: Partial<Record<string, unknown>>, unit: FoodBaseUnit): Record<string, string> {
  const max = FOOD_GRAMS_MAX[unit];
  const errors: Record<string, string> = {};
  for (const key of GRAM_NUTRIENT_KEYS) {
    const value = values[key];
    if (typeof value === "number" && value > max) errors[key] = `Must be at most ${max} per 100${unit}.`;
  }
  return errors;
}

/** `PUT /api/v1/foods/[id]/servings/order`: every current serving id, once, in the new order. */
export const reorderServingsSchema = z.strictObject({
  servingIds: z
    .array(idParam)
    .max(SERVINGS_PER_FOOD_MAX)
    .refine((ids) => new Set(ids).size === ids.length, { error: "Must not repeat an id." }),
});

/** `GET /api/v1/foods?q=&includeArchived=true&limit=`. */
export const listFoodsQuerySchema = z.object({
  q: z.string().max(FOOD_SEARCH_MAX).optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
  limit: queryInt({ min: 1, max: FOOD_LIST_LIMIT_MAX }).optional(),
});

export type ListFoodsQuery = z.output<typeof listFoodsQuerySchema>;
