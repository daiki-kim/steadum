import { defineRoute, ok, type AuthResolver } from "@/server/http";

import { getContributions } from "./service";

/**
 * `GET /api/v1/contributions` (spec 11) → `{ today, from, workouts, meals }`:
 * today in the owner's time zone, the first day of the 53 weeks, and per
 * kind the days with a non-zero count as `{ date, count, level }`, oldest
 * first. A workout day with cardio also has `cardio: { strengthSets,
 * cardioSeconds }` (WK-5), and its `count` is set-equivalents. Built from a
 * resolver so tests can pass their own.
 */
export function contributionRoutes(auth: AuthResolver) {
  return {
    GET: defineRoute({
      auth,
      handler: async ({ user, tx }) => ok(await getContributions(tx, user.id)),
    }),
  };
}
