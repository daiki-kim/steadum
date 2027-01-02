import { z } from "zod";

import { created, defineRoute, idParam, noContent, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { createEntrySchema, dayParams, deleteEntrySchema, updateEntrySchema } from "./schema";
import { createFoodEntry, deleteFoodEntry, getFoodDay, hasFoodEntries, updateFoodEntry } from "./service";

const constraints: ConstraintMap = {
  food_entry_quantity_positive: { field: "quantity", message: "Must be greater than 0." },
  food_entry_meal_valid: { field: "meal" },
};

const params = z.object({ id: idParam });

/**
 * Meal logging (spec 7.3, 7.4, 7.7). Built from a resolver so tests can pass
 * their own; the route files pass `sessionAuth`.
 *
 * - `POST /api/v1/food-entries { foodId, localDate, meal, quantity }` → 201,
 *   the entry with its snapshot, and `firstOfKind`: whether the owner had no
 *   food entry before it (MOTION-3, the weaker rule of `hasFoodEntries`). A day after the owner's today is 422
 *   `future_date`; another owner's food is the same 404 as an unknown one.
 * - `PATCH /api/v1/food-entries/[id] { version, localDate?, meal?, quantity? }`
 *   → the corrected entry (same row, so `version` chains per path).
 * - `DELETE /api/v1/food-entries/[id] { version }` → 204; a stale version is 409.
 * - `GET /api/v1/food-days/[date]` → `{ date, meals, totals, target }`.
 */
export function mealRoutes(auth: AuthResolver) {
  const create = defineRoute({
    auth,
    idempotent: true,
    body: createEntrySchema,
    constraints,
    handler: async ({ user, body, tx }) => {
      const firstOfKind = !(await hasFoodEntries(tx, user.id));
      return created({ ...(await createFoodEntry(tx, user.id, body)), firstOfKind });
    },
  });

  const update = defineRoute({
    auth,
    idempotent: true,
    params,
    body: updateEntrySchema,
    constraints,
    handler: async ({ user, params, body, tx }) => ok(await updateFoodEntry(tx, user.id, params.id, body)),
  });

  const remove = defineRoute({
    auth,
    idempotent: true,
    params,
    body: deleteEntrySchema,
    handler: async ({ user, params, body, tx }) => {
      await deleteFoodEntry(tx, user.id, params.id, body.version);
      return noContent();
    },
  });

  const day = defineRoute({
    auth,
    params: dayParams,
    handler: async ({ user, params, tx }) => ok(await getFoodDay(tx, user.id, params.date)),
  });

  return { create, update, remove, day };
}
