import { z } from "zod";

import { created, defineRoute, idParam, notFound, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { createFoodSchema, listFoodsQuerySchema, reorderServingsSchema, servingSchema, updateFoodSchema } from "./schema";
import { addServing, createFood, deleteServing, getFood, listFoods, reorderServings, updateFood } from "./service";

const constraints: ConstraintMap = {
  food_name_not_blank: { field: "name", message: "Must not be blank." },
  food_serving_quantity_positive: { field: "quantity", message: "Must be greater than 0." },
  // Candidate changes are serialized on the food row, so this is a last resort.
  food_serving_position_unique: { status: 409, code: "conflict", message: "The conversion candidates were changed by another request." },
};

const params = z.object({ id: idParam });
const servingParams = z.object({ id: idParam, servingId: idParam });

/**
 * `/api/v1/foods/**` (spec 7.1–7.3). Built from a resolver so tests can pass
 * their own; the route files pass `sessionAuth`.
 *
 * - `GET ?q=&includeArchived=true&limit=` → `{ items, hasMore }`: common + own;
 *   `hasMore` is true when more foods matched than `limit` returned.
 * - `POST` → 201, a food of the owner's own (with optional `servings`). With
 *   `basis: { label, quantity, asServing? }` the values are per that amount and
 *   stored converted to per 100; the basis is the first candidate unless
 *   `asServing: false` (FOOD-17).
 * - `GET /[id]` → a common or own food (archived included); else 404.
 * - `PATCH /[id]` → edit / archive / restore an own food. Common, foreign and
 *   unknown ids are the same 404; a stale `version` is 409. A body with only
 *   `version` changes nothing (the version is not bumped).
 * - `POST /[id]/servings` → 201, the food with the candidate appended.
 * - `PUT /[id]/servings/order` → the food with its candidates reordered.
 * - `DELETE /[id]/servings/[servingId]` → the food without that candidate.
 */
export function foodRoutes(auth: AuthResolver) {
  const list = defineRoute({
    auth,
    query: listFoodsQuerySchema,
    handler: async ({ user, query, tx }) => ok(await listFoods(tx, user.id, query)),
  });

  const create = defineRoute({
    auth,
    idempotent: true,
    body: createFoodSchema,
    constraints,
    handler: async ({ user, body, tx }) => created(await createFood(tx, user.id, body)),
  });

  const get = defineRoute({
    auth,
    params,
    handler: async ({ user, params, tx }) => {
      const food = await getFood(tx, user.id, params.id);
      if (!food) throw notFound();
      return ok(food);
    },
  });

  const update = defineRoute({
    auth,
    idempotent: true,
    params,
    body: updateFoodSchema,
    constraints,
    handler: async ({ user, params, body, tx }) => ok(await updateFood(tx, user.id, params.id, body)),
  });

  const addServingRoute = defineRoute({
    auth,
    idempotent: true,
    params,
    body: servingSchema,
    constraints,
    handler: async ({ user, params, body, tx }) => created(await addServing(tx, user.id, params.id, body)),
  });

  const reorderServingsRoute = defineRoute({
    auth,
    idempotent: true,
    params,
    body: reorderServingsSchema,
    constraints,
    handler: async ({ user, params, body, tx }) => ok(await reorderServings(tx, user.id, params.id, body.servingIds)),
  });

  const deleteServingRoute = defineRoute({
    auth,
    idempotent: true,
    params: servingParams,
    handler: async ({ user, params, tx }) => ok(await deleteServing(tx, user.id, params.id, params.servingId)),
  });

  return {
    list,
    create,
    get,
    update,
    addServing: addServingRoute,
    reorderServings: reorderServingsRoute,
    deleteServing: deleteServingRoute,
  };
}
