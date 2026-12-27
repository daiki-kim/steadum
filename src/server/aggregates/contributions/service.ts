import { and, asc, eq, gte, lt, lte, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { foodEntries, profiles, workoutSessionExercises, workoutSessions, workoutSets } from "@/server/db/schema";
import type { Transaction } from "@/server/http";
import { contributionLevel, type CardioParts, type ContributionDay, type ContributionKind, type Contributions } from "@/shared/contributions";
import { last53Weeks, localDayRange, normalizeTimeZone, todayIn } from "@/shared/time";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

/** Zone used when the owner has no profile row yet (the `profiles.timezone` default). */
const DEFAULT_TIME_ZONE = "Asia/Tokyo";

async function ownerTimeZone(db: Executor, ownerId: string): Promise<string> {
  const [profile] = await db.select({ timezone: profiles.timezone }).from(profiles).where(eq(profiles.ownerId, ownerId));
  // A zone Intl no longer knows must not turn the map into a 500.
  return (profile && normalizeTimeZone(profile.timezone)) ?? DEFAULT_TIME_ZONE;
}

/**
 * `hasResult` of `src/shared/workouts` in SQL, for a set joined with its
 * session exercise: reps entered, and a weight too unless the exercise is
 * recorded by bodyweight; a cardio entry needs its duration (WK-3). The
 * integration tests compare the two definitions over every combination of values.
 */
export const setHasResultSql: SQL = sql`(CASE WHEN ${workoutSessionExercises.recordModeSnapshot} = 'cardio' THEN ${workoutSets.durationSeconds} IS NOT NULL
  ELSE ${workoutSets.reps} IS NOT NULL AND (${workoutSessionExercises.recordModeSnapshot} = 'bodyweight' OR ${workoutSets.weightKg} IS NOT NULL) END)`;

/**
 * Sets one recorded working set counts for (spec 11.2): 1 for a strength set;
 * for a cardio entry one per 10 minutes, rounded up (600 s = 1, 601 s = 2).
 * Integer arithmetic: ceil(s / 600) = (s + 599) / 600 for s > 0.
 */
const CARDIO_SET_SECONDS = 600;
const setWeightSql: SQL = sql`CASE WHEN ${workoutSessionExercises.recordModeSnapshot} = 'cardio'
  THEN (${workoutSets.durationSeconds} + ${CARDIO_SET_SECONDS - 1}::integer) / ${CARDIO_SET_SECONDS}::integer ELSE 1 END`;

/**
 * Working sets with a result per local start date, cardio entries weighted by
 * `setWeightSql` (spec 11.2, the design decisions
 * legacy: a session belongs to the day it started). The day boundaries are
 * computed with `localDayRange` like the day listing of `/workouts/<date>`,
 * so a cell and the screen it opens agree; Postgres only buckets
 * `started_at` into them (`width_bucket` over the sorted boundaries) and the
 * window is a range predicate on the `(owner_id, started_at)` index.
 */
/** A day's count, and for workouts its cardio parts when it has cardio. */
type DayCount = { count: number; cardio?: CardioParts };

async function workoutCounts(db: Executor, ownerId: string, dates: string[], timeZone: string): Promise<Map<string, DayCount>> {
  const boundaries = dates.map((date) => localDayRange(date, timeZone).start);
  boundaries.push(localDayRange(dates.at(-1)!, timeZone).end);
  const array = `{${boundaries.map((b) => `"${b.toISOString()}"`).join(",")}}`;
  const bucket = sql<number>`width_bucket(${workoutSessions.startedAt}, ${array}::timestamptz[])`;

  const rows = await db
    .select({
      bucket,
      count: sql<number>`sum(${setWeightSql})::int`,
      // The day's parts (WK-5): strength working sets, and the cardio time in seconds.
      strengthSets: sql<number>`count(*) FILTER (WHERE ${workoutSessionExercises.recordModeSnapshot} <> 'cardio')::int`,
      cardioSeconds: sql<number>`coalesce(sum(${workoutSets.durationSeconds}) FILTER (WHERE ${workoutSessionExercises.recordModeSnapshot} = 'cardio'), 0)::int`,
    })
    .from(workoutSessions)
    .innerJoin(
      workoutSessionExercises,
      and(eq(workoutSessionExercises.sessionId, workoutSessions.id), eq(workoutSessionExercises.ownerId, ownerId)),
    )
    .innerJoin(workoutSets, and(eq(workoutSets.sessionExerciseId, workoutSessionExercises.id), eq(workoutSets.ownerId, ownerId)))
    .where(
      and(
        eq(workoutSessions.ownerId, ownerId),
        eq(workoutSessions.status, "completed"),
        gte(workoutSessions.startedAt, boundaries[0]!),
        lt(workoutSessions.startedAt, boundaries.at(-1)!),
        eq(workoutSets.kind, "working"),
        setHasResultSql,
      ),
    )
    // By position: the bucket expression carries a parameter, and a repeated one would not match it.
    .groupBy(sql`1`);

  // Bucket i (1-based) is [boundaries[i-1], boundaries[i]), i.e. dates[i-1].
  return new Map(
    rows.map((row) => {
      const seconds = Number(row.cardioSeconds);
      const day: DayCount = seconds > 0 ? { count: Number(row.count), cardio: { strengthSets: Number(row.strengthSets), cardioSeconds: seconds } } : { count: Number(row.count) };
      return [dates[Number(row.bucket) - 1]!, day];
    }),
  );
}

/** Meal slots with at least one food entry per local date (spec 11.3). */
async function mealCounts(db: Executor, ownerId: string, from: string, to: string): Promise<Map<string, DayCount>> {
  const rows = await db
    .select({ date: foodEntries.localDate, count: sql<number>`count(DISTINCT ${foodEntries.meal})::int` })
    .from(foodEntries)
    .where(and(eq(foodEntries.ownerId, ownerId), gte(foodEntries.localDate, from), lte(foodEntries.localDate, to)))
    .groupBy(foodEntries.localDate)
    .orderBy(asc(foodEntries.localDate));
  return new Map(rows.map((row) => [row.date, { count: Number(row.count) }]));
}

function present(kind: ContributionKind, dates: string[], counts: Map<string, DayCount>): ContributionDay[] {
  const days: ContributionDay[] = [];
  for (const date of dates) {
    const day = counts.get(date);
    if (!day || day.count <= 0) continue;
    days.push(day.cardio ? { date, count: day.count, level: contributionLevel(kind, day.count), cardio: day.cardio } : { date, count: day.count, level: contributionLevel(kind, day.count) });
  }
  return days;
}

/**
 * Contribution map of `ownerId` (spec 11): the 53 weeks ending today in the owner's
 * time zone (weeks start on Sunday, `last53Weeks`), with the days that have a
 * non-zero count, oldest first.
 */
export async function getContributions(db: Executor, ownerId: string, now: Date = new Date()): Promise<Contributions> {
  const timeZone = await ownerTimeZone(db, ownerId);
  const today = todayIn(timeZone, now);
  const dates = last53Weeks(today).flat();
  const from = dates[0]!;
  const [workouts, meals] = [await workoutCounts(db, ownerId, dates, timeZone), await mealCounts(db, ownerId, from, today)];
  return {
    today,
    from,
    workouts: present("workouts", dates, workouts),
    meals: present("meals", dates, meals),
  };
}
