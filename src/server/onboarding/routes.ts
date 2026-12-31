import { z } from "zod";

import { defineRoute, ok, type AuthResolver } from "@/server/http";
import { HINT_AREAS, INTRO_OUTCOMES, LOG_FOCUSES } from "@/shared/onboarding";

import { dismissHint, endIntro, readOnboarding, replayOnboarding } from "./service";

/**
 * `/api/v1/onboarding/*` (spec 4.5, 12.1). Every answer is the frame's view
 * of the caller's state (`OnboardingView`). The writes are idempotent
 * transitions (end the intro, add a hint to the dismissed set, start a new
 * round), so they carry no version: a resend or a second device lands on the
 * same state.
 *
 * - `GET /` answers the view as it stands (Today's first-records card reads it
 *   again on mount and after the user's own changes, ONB-7).
 * - `POST /intro { outcome: "completed" | "skipped", round, focus? }` ends the
 *   intro of that round and stores the answer `focus` ("workouts" | "meals" |
 *   "both") when given; without it the stored one is kept. Another round's
 *   ending is ignored, the focus included.
 * - `POST /hints { area }` dismisses that area's hint.
 * - `POST /replay` shows the intro and every hint again.
 */
export function onboardingRoutes(auth: AuthResolver) {
  const view = {
    GET: defineRoute({
      auth,
      handler: async ({ user, tx }) => ok(await readOnboarding(tx, user.id)),
    }),
  };
  const intro = {
    POST: defineRoute({
      auth,
      idempotent: true,
      body: z.strictObject({ outcome: z.enum(INTRO_OUTCOMES), round: z.string().min(1).max(64), focus: z.enum(LOG_FOCUSES).optional() }),
      handler: async ({ user, body, tx }) => ok(await endIntro(tx, user.id, body.outcome, body.round, body.focus)),
    }),
  };
  const hints = {
    POST: defineRoute({
      auth,
      idempotent: true,
      body: z.strictObject({ area: z.enum(HINT_AREAS) }),
      handler: async ({ user, body, tx }) => ok(await dismissHint(tx, user.id, body.area)),
    }),
  };
  const replay = {
    POST: defineRoute({
      auth,
      idempotent: true,
      handler: async ({ user, tx }) => ok(await replayOnboarding(tx, user.id)),
    }),
  };
  return { view, intro, hints, replay };
}
