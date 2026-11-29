import { z } from "zod";

import { defineRoute, idParam, notFound, ok, queryInt, validationFailed, type AuthResolver } from "@/server/http";
import { DEFAULT_PROGRESS_RANGE, HISTORY_PAGE_DEFAULT, HISTORY_PAGE_MAX, PROGRESS_RANGES } from "@/shared/workouts/progress";

import { getExerciseProgress, listWorkoutHistory, parseHistoryCursor } from "./progress";

const progressQuery = z.object({
  range: z.enum(PROGRESS_RANGES).optional(),
});

const historyQuery = z.object({
  cursor: z.string().optional(),
  limit: queryInt({ min: 1, max: HISTORY_PAGE_MAX }).optional(),
});

/**
 * Read-only aggregates of the workout history (spec 6.6, 6.7, B-015). Built
 * from a resolver so tests can pass their own.
 *
 * - `GET /api/v1/exercises/[id]/progress?range=30d|90d|1y|all` (default 90d) →
 *   `ExerciseProgress`; an unknown or another user's exercise is the same 404.
 * - `GET /api/v1/workout-history?cursor=&limit=` → `WorkoutHistoryPage`
 *   (completed sessions, newest first; `limit` 1–50, default 20).
 */
export function workoutProgressRoutes(auth: AuthResolver) {
  return {
    progress: defineRoute({
      auth,
      params: z.object({ id: idParam }),
      query: progressQuery,
      handler: async ({ user, params, query, tx }) => {
        const progress = await getExerciseProgress(tx, user.id, params.id, query.range ?? DEFAULT_PROGRESS_RANGE);
        if (!progress) throw notFound();
        return ok(progress);
      },
    }),

    history: defineRoute({
      auth,
      query: historyQuery,
      handler: async ({ user, query, tx }) => {
        const cursor = query.cursor === undefined ? null : parseHistoryCursor(query.cursor);
        if (query.cursor !== undefined && !cursor) {
          throw validationFailed({ cursor: "Must be a cursor from a previous page." });
        }
        return ok(await listWorkoutHistory(tx, user.id, { cursor, limit: query.limit ?? HISTORY_PAGE_DEFAULT }));
      },
    }),
  };
}
