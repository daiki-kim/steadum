import { sql } from "drizzle-orm";
import { check, pgTable, text } from "drizzle-orm/pg-core";

import { HINT_AREAS, INTRO_STATES } from "@/shared/onboarding";

import { createdAt, oneOf, timestamptz, updatedAt } from "./columns";
import { ownerId } from "./users";

/**
 * First-run onboarding state, one row per user (spec 4.5, ONB-2). Written at
 * the first sign-up (`intro = 'pending'`) and by the intro, the hints and the
 * replay in Settings, so a second device shows neither again. Accounts made
 * before onboarding existed have no row and see neither.
 *
 * `round_started_at` is when the current showing of the intro began (sign-up
 * or the last replay); the client tells a replay from a stale read by it.
 */
export const onboardingStates = pgTable(
  "onboarding_states",
  {
    ownerId: ownerId().primaryKey(),
    intro: text("intro", { enum: INTRO_STATES }).notNull().default("pending"),
    dismissedHints: text("dismissed_hints").array().notNull().default(sql`'{}'::text[]`),
    roundStartedAt: timestamptz("round_started_at").notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("onboarding_intro_valid", oneOf(t.intro, INTRO_STATES)),
    check(
      "onboarding_dismissed_hints_valid",
      sql`${t.dismissedHints} <@ ARRAY[${sql.raw(HINT_AREAS.map((area) => `'${area}'`).join(", "))}]::text[]`,
    ),
  ],
);
