import { created, defineRoute, ok, type AuthResolver } from "@/server/http";

import { saveTargetSchema, targetQuerySchema } from "./schema";
import { getTargetForDate, listTargets, ownerDay, ownerToday, setTarget } from "./service";

/**
 * `/api/v1/nutrition-targets` (spec 7.6). Built from a resolver so tests can
 * pass their own; the route file passes `sessionAuth`.
 *
 * - `GET ?date=YYYY-MM-DD` → `{ date, target }`: the set in force on that day
 *   (default: today in the owner's time zone), `target: null` when none is.
 * - `POST { calories, proteinPct, fatPct, carbPct, version }` → the set in
 *   force from today, grams derived (DESIGN-7; 422 `pfcTotal` unless the
 *   percents total 100): 201 when a new set starts today, 200 when today's set was
 *   replaced, 409 `version_conflict` when `version` is not today's set's.
 * - `GET /history` → `{ today, ageYears, items }`: every set of the caller,
 *   newest effective date first, the owner's today (the day a save starts
 *   on) and the age on it (the editor's reference band, DESIGN-7; `null`
 *   without a birth date), for the target screen's history and the version
 *   it saves on (B-022).
 */
export function nutritionTargetRoutes(auth: AuthResolver) {
  const GET = defineRoute({
    auth,
    query: targetQuerySchema,
    handler: async ({ user, query, tx }) => {
      const date = query.date ?? (await ownerToday(tx, user.id));
      return ok({ date, target: await getTargetForDate(tx, user.id, date) });
    },
  });

  const POST = defineRoute({
    auth,
    idempotent: true,
    body: saveTargetSchema,
    handler: async ({ user, body, tx }) => {
      const { version, ...values } = body;
      const saved = await setTarget(tx, user.id, values, version);
      return saved.created ? created(saved.target) : ok(saved.target);
    },
  });

  const history = defineRoute({
    auth,
    handler: async ({ user, tx }) => {
      const { today, ageYears } = await ownerDay(tx, user.id);
      return ok({ today, ageYears, items: await listTargets(tx, user.id) });
    },
  });

  return { GET, POST, history };
}
