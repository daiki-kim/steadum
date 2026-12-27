import { eq, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { onboardingStates } from "@/server/db/schema";
import type { Transaction } from "@/server/http";
import { HINT_AREAS, NO_ONBOARDING, type HintArea, type IntroOutcome, type OnboardingView } from "@/shared/onboarding";

/** A handler's `tx`, or the database itself (the app frame, scripts, tests). */
export type Executor = Database | Transaction;

type Row = typeof onboardingStates.$inferSelect;

/** What the frame shows for a row; no row shows nothing (an account made before onboarding). */
export function presentOnboarding(row: Row | undefined): OnboardingView {
  if (!row) return NO_ONBOARDING;
  const dismissed = new Set(row.dismissedHints);
  return {
    introPending: row.intro === "pending",
    hints: HINT_AREAS.filter((area) => !dismissed.has(area)),
    round: row.roundStartedAt.toISOString(),
  };
}

export async function readOnboarding(db: Executor, ownerId: string): Promise<OnboardingView> {
  const [row] = await db.select().from(onboardingStates).where(eq(onboardingStates.ownerId, ownerId));
  return presentOnboarding(row);
}

/** The first sign-up's state: the intro to show and every hint (spec 4.5). Called only when the user is created. */
export async function startOnboarding(db: Executor, ownerId: string): Promise<void> {
  await db.insert(onboardingStates).values({ ownerId }).onConflictDoNothing({ target: onboardingStates.ownerId });
}

/**
 * Ends the intro of `round` (the `OnboardingView.round` it was shown for)
 * as completed or skipped. An ending for another round, such as an offline
 * skip sent after a replay on another device, is ignored: the current state
 * is answered and nothing is written, so the new round's intro still shows.
 * An account without a row (made before onboarding) never had an intro:
 * nothing is written either.
 */
export async function endIntro(db: Executor, ownerId: string, outcome: IntroOutcome, round: string): Promise<OnboardingView> {
  // Locked, so a replay cannot start a new round between the check and the write.
  const [current] = await db.select().from(onboardingStates).where(eq(onboardingStates.ownerId, ownerId)).for("update");
  if (!current || presentOnboarding(current).round !== round) return presentOnboarding(current);
  const [row] = await db
    .update(onboardingStates)
    .set({ intro: outcome, updatedAt: sql`now()` })
    .where(eq(onboardingStates.ownerId, ownerId))
    .returning();
  return presentOnboarding(row);
}

/** Dismisses one area's hint for good; dismissing it again changes nothing. No row: nothing is written. */
export async function dismissHint(db: Executor, ownerId: string, area: HintArea): Promise<OnboardingView> {
  const [row] = await db
    .update(onboardingStates)
    .set({
      dismissedHints: sql`CASE WHEN ${area}::text = ANY(${onboardingStates.dismissedHints}) THEN ${onboardingStates.dismissedHints} ELSE array_append(${onboardingStates.dismissedHints}, ${area}::text) END`,
      updatedAt: sql`now()`,
    })
    .where(eq(onboardingStates.ownerId, ownerId))
    .returning();
  return presentOnboarding(row);
}

/** Settings' replay (spec 4.5, 12.1): the intro again and every hint again, as a new round. */
export async function replayOnboarding(db: Executor, ownerId: string): Promise<OnboardingView> {
  const fresh = { intro: "pending" as const, dismissedHints: [], roundStartedAt: sql`clock_timestamp()`, updatedAt: sql`now()` };
  const [row] = await db
    .insert(onboardingStates)
    .values({ ownerId, ...fresh })
    .onConflictDoUpdate({ target: onboardingStates.ownerId, set: fresh })
    .returning();
  return presentOnboarding(row);
}
