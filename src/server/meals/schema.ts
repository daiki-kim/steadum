import { z } from "zod";

import { idParam, versionField } from "@/server/http";
import { hasAtMostDecimals } from "@/shared/foods";
import { ENTRY_QUANTITY_DECIMALS, ENTRY_QUANTITY_MAX, MEALS } from "@/shared/nutrition";
import { isValidLocalDate } from "@/shared/time";

const localDate = z.string().refine(isValidLocalDate, { error: "Must be a date in YYYY-MM-DD form." });

/** g or ml of the food's base unit: > 0 (spec 7.3), at most 100000, 3 decimals (numeric(10,3)). Never rounded. */
const quantity = z
  .number()
  .positive()
  .max(ENTRY_QUANTITY_MAX)
  .refine((value) => hasAtMostDecimals(value, ENTRY_QUANTITY_DECIMALS), {
    error: `Must have at most ${ENTRY_QUANTITY_DECIMALS} decimal places.`,
  });

const meal = z.enum(MEALS);

/**
 * `POST /api/v1/food-entries`. The client converts a chosen conversion
 * candidate to g/ml itself (spec 7.3: the converted amount stays adjustable),
 * so the amount is what is logged; `servingId` names the candidate the amount
 * came from, only so an estimated portion's grams are marked as an estimate
 * (FOOD-14). Unknown keys (nutrients, names) are a 422: the snapshot always
 * comes from the food and candidate rows.
 */
export const createEntrySchema = z.strictObject({
  foodId: idParam,
  localDate,
  meal,
  quantity,
  servingId: idParam.optional(),
});
export type CreateEntry = z.output<typeof createEntrySchema>;

/**
 * `PATCH /api/v1/food-entries/[id]`: a correction. A key left out keeps its
 * value; none of them can be cleared. The food cannot be swapped (delete and
 * log again).
 */
export const updateEntrySchema = z
  .strictObject({
    version: versionField,
    localDate: localDate.optional(),
    meal: meal.optional(),
    quantity: quantity.optional(),
    /** The candidate a new `quantity` came from (FOOD-14); meaningless without one. */
    servingId: idParam.optional(),
  })
  .refine((body) => body.servingId === undefined || body.quantity !== undefined, {
    path: ["servingId"],
    error: "Must come with quantity.",
  });
export type UpdateEntry = z.output<typeof updateEntrySchema>;

/** `/api/v1/food-days/[date]`: an impossible date is a 404 like any malformed path id. */
export const dayParams = z.object({ date: localDate });

/**
 * `DELETE /api/v1/food-entries/[id]` body: the version of the entry the user
 * confirmed deleting (the screen shows its values first). Required; a stale
 * one is 409, so a correction made in another tab is never deleted unseen.
 * It is in the body, not the query, so the client queue chains it with the
 * PATCHes of the same path (src/client/README.md, lessons).
 */
export const deleteEntrySchema = z.strictObject({ version: versionField });
