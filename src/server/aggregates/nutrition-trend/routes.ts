import { z } from "zod";

import { defineRoute, ok, type AuthResolver } from "@/server/http";
import { isValidLocalDate } from "@/shared/time";

import { getNutritionTrend } from "./service";

const localDate = z.string().refine(isValidLocalDate, { error: "Must be a date in YYYY-MM-DD form." });

/** `GET /api/v1/food-days/trend?from=&to=` (both inclusive). */
export const nutritionTrendQuerySchema = z.object({
  from: localDate.optional(),
  to: localDate.optional(),
});

/**
 * `GET /api/v1/food-days/trend?from=&to=` (spec 7.7, B-041) →
 * `{ from, to, days, targets }`: the daily calories and PFC of the days with
 * entries ("Known values only" when a value is missing) with the target in force each
 * day, and the target sets that draw the line over the whole period. Built
 * from a resolver so tests can pass their own.
 */
export function nutritionTrendRoutes(auth: AuthResolver) {
  return {
    GET: defineRoute({
      auth,
      query: nutritionTrendQuerySchema,
      handler: async ({ user, query, tx }) => ok(await getNutritionTrend(tx, user.id, query)),
    }),
  };
}
