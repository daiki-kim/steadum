import { z } from "zod";

import { created, defineRoute, idParam, noContent, notFound, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import {
  addExerciseSchema,
  addSetSchema,
  deleteSchema,
  listSessionsQuerySchema,
  startSessionSchema,
  updateSessionExerciseSchema,
  updateSessionSchema,
  updateSetSchema,
} from "./schema";
import {
  addExercise,
  addSet,
  deleteSession,
  getActiveSession,
  getSession,
  listSessionsOn,
  removeSessionExercise,
  removeSet,
  startSession,
  updateSession,
  updateSessionExercise,
  updateSet,
} from "./service";
import { getSessionTargets } from "./targets";

const constraints: ConstraintMap = {
  workout_session_duration_range: { field: "durationSeconds", message: "Must be between 60 and 86400." },
  workout_session_ended_iff_completed: { field: "endedAt", message: "Only a completed session has an end." },
  workout_set_added_xor_assistance: { field: "assistanceWeightKg", message: "Added and assistance weight cannot both be set." },
};

const sessionParams = z.object({ id: idParam });
const entryParams = z.object({ id: idParam, sessionExerciseId: idParam });
const setParams = z.object({ id: idParam, sessionExerciseId: idParam, setId: idParam });

/**
 * `/api/v1/workout-sessions/**` (spec 6.4, 6.6). Built from a resolver so
 * tests can pass their own; the route files pass `sessionAuth`.
 *
 * Every version travels with the row it belongs to (src/client/README.md):
 * the session's own fields on `/[id]`, a session exercise's set order on
 * `/[id]/exercises/[sessionExerciseId]`, a set's values on `.../sets/[setId]`.
 * Creating a child never sends the parent's version. A DELETE sends the
 * version of the row it deletes as `{ version }` in the JSON body.
 *
 * - `GET ?date=YYYY-MM-DD` → `{ items }`: sessions started that day (owner's time zone).
 * - `POST` → 201 session (empty or `{ templateId }`); 409 `active_session_exists` with `error.current`.
 * - `GET /active` → `{ session }` (the one in progress, or `null`).
 * - `GET|PATCH|DELETE /[id]`.
 * - `GET /[id]/targets` → `{ items }`: the previous result of each exercise (spec 6.5, read-only).
 * - `POST /[id]/exercises` → 201 session exercise; `PATCH|DELETE /[id]/exercises/[sessionExerciseId]`.
 * - `POST /[id]/exercises/[sessionExerciseId]/sets` → 201 set; `PATCH|DELETE .../sets/[setId]`.
 */
export function workoutSessionRoutes(auth: AuthResolver) {
  return {
    list: defineRoute({
      auth,
      query: listSessionsQuerySchema,
      handler: async ({ user, query, tx }) => ok({ items: await listSessionsOn(tx, user.id, query.date) }),
    }),

    start: defineRoute({
      auth,
      idempotent: true,
      body: startSessionSchema,
      handler: async ({ user, body, tx }) => created(await startSession(tx, user.id, body)),
    }),

    active: defineRoute({
      auth,
      handler: async ({ user, tx }) => ok({ session: await getActiveSession(tx, user.id) }),
    }),

    get: defineRoute({
      auth,
      params: sessionParams,
      handler: async ({ user, params, tx }) => {
        const session = await getSession(tx, user.id, params.id);
        if (!session) throw notFound();
        return ok(session);
      },
    }),

    targets: defineRoute({
      auth,
      params: sessionParams,
      handler: async ({ user, params, tx }) => {
        const items = await getSessionTargets(tx, user.id, params.id);
        if (!items) throw notFound();
        return ok({ items });
      },
    }),

    // Every answer carries `firstOfKind` (MOTION-3): true only when this request completed the owner's first
    // session with a recorded working set; false on any other change, including a repeated completion.
    update: defineRoute({
      auth,
      idempotent: true,
      params: sessionParams,
      body: updateSessionSchema,
      constraints,
      handler: async ({ user, params, body, tx }) => ok(await updateSession(tx, user.id, params.id, body)),
    }),

    remove: defineRoute({
      auth,
      idempotent: true,
      params: sessionParams,
      body: deleteSchema,
      handler: async ({ user, params, body, tx }) => {
        await deleteSession(tx, user.id, params.id, body.version);
        return noContent();
      },
    }),

    addExercise: defineRoute({
      auth,
      idempotent: true,
      params: sessionParams,
      body: addExerciseSchema,
      handler: async ({ user, params, body, tx }) => created(await addExercise(tx, user.id, params.id, body)),
    }),

    updateExercise: defineRoute({
      auth,
      idempotent: true,
      params: entryParams,
      body: updateSessionExerciseSchema,
      handler: async ({ user, params, body, tx }) =>
        ok(await updateSessionExercise(tx, user.id, params.id, params.sessionExerciseId, body)),
    }),

    removeExercise: defineRoute({
      auth,
      idempotent: true,
      params: entryParams,
      body: deleteSchema,
      handler: async ({ user, params, body, tx }) => {
        await removeSessionExercise(tx, user.id, params.id, params.sessionExerciseId, body.version);
        return noContent();
      },
    }),

    addSet: defineRoute({
      auth,
      idempotent: true,
      params: entryParams,
      body: addSetSchema,
      constraints,
      handler: async ({ user, params, body, tx }) => created(await addSet(tx, user.id, params.id, params.sessionExerciseId, body)),
    }),

    updateSet: defineRoute({
      auth,
      idempotent: true,
      params: setParams,
      body: updateSetSchema,
      constraints,
      handler: async ({ user, params, body, tx }) =>
        ok(await updateSet(tx, user.id, params.id, params.sessionExerciseId, params.setId, body)),
    }),

    removeSet: defineRoute({
      auth,
      idempotent: true,
      params: setParams,
      body: deleteSchema,
      handler: async ({ user, params, body, tx }) => {
        await removeSet(tx, user.id, params.id, params.sessionExerciseId, params.setId, body.version);
        return noContent();
      },
    }),
  };
}
