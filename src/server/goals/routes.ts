import { created, defineRoute, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { endGoalSchema, idParams, startGoalSchema } from "./schema";
import { endGoal, getGoals, startGoal } from "./service";

const constraints: ConstraintMap = {
  // Two starts that both passed the check in `startGoal`: the later one loses here.
  body_goal_one_active_per_owner: { status: 409, code: "active_goal_exists", message: "Another body goal is in progress. End it first." },
  // Checked by zod first; these only translate a value that slipped past it.
  body_goal_target_weight_positive: { field: "targetWeightKg", message: "Must be greater than 0." },
  body_goal_target_body_fat_range: { field: "targetBodyFatPercent", message: "Must be between 0 and 100." },
};

/**
 * `/api/v1/body-goals/**` (spec 9). Built from a resolver so tests can pass
 * their own; the route files pass `sessionAuth`.
 *
 * - `GET` → `{ today, current, active, past }` (`BodyGoalsView`).
 * - `POST { targetWeightKg, targetBodyFatPercent?, deadline? }` → 201 goal,
 *   started with the latest weight and body fat percentage as its start values. 409
 *   `active_goal_exists` while another goal is active.
 * - `PATCH /[id] { version, status: "achieved" | "cancelled" }` → 200 goal,
 *   ended now. A stale version or an ended goal is 409 `version_conflict`
 *   with the goal; unknown and other users' ids are 404. Goals have no DELETE:
 *   ended goals stay as history (spec 9.2).
 */
export function bodyGoalRoutes(auth: AuthResolver) {
  const list = {
    GET: defineRoute({
      auth,
      handler: async ({ user, tx }) => ok(await getGoals(tx, user.id)),
    }),
    POST: defineRoute({
      auth,
      idempotent: true,
      body: startGoalSchema,
      constraints,
      handler: async ({ user, body, tx }) => created(await startGoal(tx, user.id, body)),
    }),
  };

  const item = {
    PATCH: defineRoute({
      auth,
      idempotent: true,
      params: idParams,
      body: endGoalSchema,
      handler: async ({ user, params, body, tx }) => ok(await endGoal(tx, user.id, params.id, body.status, body.version)),
    }),
  };

  return { list, item };
}
