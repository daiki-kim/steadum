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
  NUTRIENT_KEYS,
  perHundred,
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
 * The amount a label's values are printed for (FOOD-17, DESIGN-8 3.3): the
 * nutrients sent are per `quantity` of the base unit. `asServing` (default
 * true) also keeps it as the food's first conversion candidate.
 */
export const basisSchema = z.strictObject({
  label: servingSchema.shape.label,
  quantity: servingSchema.shape.quantity,
  asServing: z.boolean().default(true),
});

/** A value as typed: non-negative and finite; the per-100 bounds are checked after any conversion. */
const amount = z.number().min(0);

/** The per-100 rule of each nutrient (B-020). */
const PER_100: Record<(typeof NUTRIENT_KEYS)[number], z.ZodType<number>> = {
  calories,
  proteinG: grams,
  fatG: grams,
  carbG: grams,
  sugarG: grams,
  fiberG: grams,
  saltG: grams,
};

type Basis = z.output<typeof basisSchema>;

/** The nutrients of `food` per 100 of its unit: as sent, or converted from `basis` to the column scale. */
function toPer100<T extends Partial<Record<(typeof NUTRIENT_KEYS)[number], unknown>>>(food: T, basis: Basis | undefined): T {
  if (!basis) return food;
  const converted = { ...food };
  for (const key of NUTRIENT_KEYS) {
    const value = food[key];
    // A negative or non-finite value is left as sent: its own field check reports it (JSON 1e400 is Infinity).
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) (converted as Record<string, unknown>)[key] = perHundred(value, basis.quantity, key === "calories" ? CALORIES_DECIMALS : GRAMS_DECIMALS);
  }
  return converted;
}

/**
 * `POST /api/v1/foods`. Calories and PFC are required, sugar / fiber / salt
 * optional (omitted or `null` = no data). Strict: the owner, a catalog slug,
 * `nameEn`, `kind` (common catalog only) and `archived` cannot be set.
 */
export const createFoodSchema = z
  .strictObject({
    name,
    baseUnit,
    calories: amount,
    proteinG: amount,
    fatG: amount,
    carbG: amount,
    sugarG: amount.nullable().optional(),
    fiberG: amount.nullable().optional(),
    saltG: amount.nullable().optional(),
    servings: z.array(servingSchema).max(SERVINGS_PER_FOOD_MAX).default([]),
    basis: basisSchema.optional(),
  })
  .superRefine(
    (food, ctx) => {
      // Runs with other fields' errors too, so every field's error is reported at once (as before FOOD-17);
      // a nutrient or unit that failed its own type check is skipped here.
      const unit = FOOD_BASE_UNITS.includes(food.baseUnit) ? food.baseUnit : undefined;
      const basis = basisSchema.safeParse(food.basis);
      const given = food.basis !== undefined;
      const converted = basis.success && given;
      // Per serving without a valid amount the per-100 values are unknown, so only their bounds wait for it
      // (the basis' own error says so); every other field error is still reported at once.
      const boundsKnown = !given || converted;
      const values = toPer100(food, basis.success ? basis.data : undefined);
      for (const key of boundsKnown ? NUTRIENT_KEYS : []) {
        const value = values[key];
        if (typeof value !== "number" || value < 0 || !Number.isFinite(value)) continue;
        const result = PER_100[key].safeParse(value);
        if (!result.success) {
          const max = key === "calories" ? FOOD_CALORIES_MAX : FOOD_GRAMS_MAX[unit ?? "ml"];
          ctx.addIssue({ code: "custom", path: [key], message: converted ? `Must be at most ${max} per 100${unit ?? "g"} once converted.` : result.error.issues[0]!.message });
        }
      }
      if (unit && boundsKnown) {
        for (const [path, message] of Object.entries(gramLimitErrors(values, unit))) {
          ctx.addIssue({ code: "custom", path: [path], message: converted ? message.replace(/\.$/, " once converted.") : message });
        }
      }
      const basisIsServing = given && (food.basis as { asServing?: unknown } | null)?.asServing !== false;
      if (basisIsServing && Array.isArray(food.servings) && food.servings.length + 1 > SERVINGS_PER_FOOD_MAX) {
        ctx.addIssue({ code: "custom", path: ["servings"], message: `A food holds at most ${SERVINGS_PER_FOOD_MAX} conversion candidates, the basis included.` });
      }
    },
    { when: (payload) => typeof payload.value === "object" && payload.value !== null },
  )
  // From here on the nutrients are per 100 of the base unit; `basis` is kept for its candidate.
  .transform((food) => toPer100(food, food.basis));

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
