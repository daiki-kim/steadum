import { and, eq, sql } from "drizzle-orm";

import { setHasResultSql } from "@/server/aggregates/contributions";
import type { Database } from "@/server/db/client";
import { foodEntries, onboardingStates, workoutSessionExercises, workoutSessions, workoutSets } from "@/server/db/schema";
import type { Transaction } from "@/server/http";
import {
  HINT_AREAS,
  NO_ONBOARDING,
  type FirstRecords,
  type HintArea,
  type IntroOutcome,
  type LogFocus,
  type OnboardingView,
} from "@/shared/onboarding";

/** A handler's `tx`, or the database itself (the app frame, scripts, tests). */
export type Executor = Database | Transaction;

type Row = typeof onboardingStates.$inferSelect;

/** The round a row's intro is shown for (`OnboardingView.round`). */
const roundOf = (row: Row) => row.roundStartedAt.toISOString();

/**
 * Whether the owner has any record each consistency map counts, with no date
 * window (ONB-3): for workouts a working set with a result in a completed
 * session, a cardio entry included (spec 11.2, the map's own definition via
 * `setHasResultSql`); for meals any food entry (spec 11.3). Two EXISTS on
 * owner-indexed tables, so the cost does not grow with the history.
 */
async function firstRecordsOf(db: Executor, ownerId: string): Promise<FirstRecords> {
  const workout = db
    .select({ one: sql`1` })
    .from(workoutSets)
    .innerJoin(
      workoutSessionExercises,
      and(eq(workoutSessionExercises.id, workoutSets.sessionExerciseId), eq(workoutSessionExercises.ownerId, ownerId)),
    )
    .innerJoin(workoutSessions, and(eq(workoutSessions.id, workoutSessionExercises.sessionId), eq(workoutSessions.ownerId, ownerId)))
    .where(and(eq(workoutSets.ownerId, ownerId), eq(workoutSessions.status, "completed"), eq(workoutSets.kind, "working"), setHasResultSql));
  const meal = db.select({ one: sql`1` }).from(foodEntries).where(eq(foodEntries.ownerId, ownerId));
  const [row] = await db.execute<{ workouts: boolean; meals: boolean }>(sql`SELECT EXISTS (${workout}) AS workouts, EXISTS (${meal}) AS meals`);
  return { workouts: row?.workouts === true, meals: row?.meals === true };
}

/**
 * What the frame shows for a row; no row shows nothing (an account made
 * before onboarding). `firstRecords` is read only while Today's card can
 * show, i.e. while the "today" hint is undismissed.
 */
async function present(db: Executor, row: Row | undefined): Promise<OnboardingView> {
  if (!row) return NO_ONBOARDING;
  const dismissed = new Set(row.dismissedHints);
  const hints = HINT_AREAS.filter((area) => !dismissed.has(area));
  return {
    introPending: row.intro === "pending",
    hints,
    round: roundOf(row),
    focus: row.focus,
    firstRecords: hints.includes("today") ? await firstRecordsOf(db, row.ownerId) : null,
  };
}

export async function readOnboarding(db: Executor, ownerId: string): Promise<OnboardingView> {
  const [row] = await db.select().from(onboardingStates).where(eq(onboardingStates.ownerId, ownerId));
  return present(db, row);
}

/** The first sign-up's state: the intro to show and every hint (spec 4.5). Called only when the user is created. */
export async function startOnboarding(db: Executor, ownerId: string): Promise<void> {
  await db.insert(onboardingStates).values({ ownerId }).onConflictDoNothing({ target: onboardingStates.ownerId });
}

/**
 * Ends the intro of `round` (the `OnboardingView.round` it was shown for)
 * as completed or skipped, storing `focus` when the user answered it;
 * without one the stored answer is kept (a replay ended by Skip does not
 * erase it). An ending for another round, such as an offline skip sent
 * after a replay on another device, is ignored: the current state
 * is answered and nothing is written, so the new round's intro still shows.
 * An account without a row (made before onboarding) never had an intro:
 * nothing is written either. The focus follows the same rule.
 */
export async function endIntro(
  db: Executor,
  ownerId: string,
  outcome: IntroOutcome,
  round: string,
  focus?: LogFocus,
): Promise<OnboardingView> {
  // Locked, so a replay cannot start a new round between the check and the write.
  const [current] = await db.select().from(onboardingStates).where(eq(onboardingStates.ownerId, ownerId)).for("update");
  if (!current || roundOf(current) !== round) return present(db, current);
  const [row] = await db
    .update(onboardingStates)
    .set({ intro: outcome, ...(focus ? { focus } : {}), updatedAt: sql`now()` })
    .where(eq(onboardingStates.ownerId, ownerId))
    .returning();
  return present(db, row);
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
  return present(db, row);
}

/** Settings' replay (spec 4.5, 12.1): the intro again and every hint again, as a new round. The stored focus is kept. */
export async function replayOnboarding(db: Executor, ownerId: string): Promise<OnboardingView> {
  const fresh = { intro: "pending" as const, dismissedHints: [], roundStartedAt: sql`clock_timestamp()`, updatedAt: sql`now()` };
  const [row] = await db
    .insert(onboardingStates)
    .values({ ownerId, ...fresh })
    .onConflictDoUpdate({ target: onboardingStates.ownerId, set: fresh })
    .returning();
  return present(db, row);
}
