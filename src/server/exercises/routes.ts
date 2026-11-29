import { z } from "zod";

import { created, defineRoute, idParam, notFound, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { createExerciseSchema, listExercisesQuerySchema, updateExerciseSchema } from "./schema";
import { createExercise, getExercise, listExercises, updateExercise } from "./service";

const constraints: ConstraintMap = {
  exercise_name_not_blank: { field: "name", message: "Must not be blank." },
};

const params = z.object({ id: idParam });

/**
 * `/api/v1/exercises` and `/api/v1/exercises/[id]` (spec 6.1). Built from a
 * resolver so tests can pass their own; the route files pass `sessionAuth`.
 *
 * - `GET ?category=&equipment=&includeArchived=true` → `{ items }`: common + own.
 * - `POST` → 201, an exercise of the owner's own.
 * - `GET /[id]` → a common or own exercise (archived included); else 404.
 * - `PATCH /[id]` → edit / archive / restore an own exercise. Common, foreign
 *   and unknown ids are the same 404; a stale `version` is 409; changing the
 *   record mode or side multiplier of a recorded exercise is 422 `exercise_in_use`.
 */
export function exerciseRoutes(auth: AuthResolver) {
  const list = defineRoute({
    auth,
    query: listExercisesQuerySchema,
    handler: async ({ user, query, tx }) => ok({ items: await listExercises(tx, user.id, query) }),
  });

  const create = defineRoute({
    auth,
    idempotent: true,
    body: createExerciseSchema,
    constraints,
    handler: async ({ user, body, tx }) => created(await createExercise(tx, user.id, body)),
  });

  const get = defineRoute({
    auth,
    params,
    handler: async ({ user, params, tx }) => {
      const exercise = await getExercise(tx, user.id, params.id);
      if (!exercise) throw notFound();
      return ok(exercise);
    },
  });

  const update = defineRoute({
    auth,
    idempotent: true,
    params,
    body: updateExerciseSchema,
    constraints,
    handler: async ({ user, params, body, tx }) => ok(await updateExercise(tx, user.id, params.id, body)),
  });

  return { list, create, get, update };
}
