import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";

import { exercises } from "@/server/db/schema";
import { localDayRange, toLocalDate, todayIn } from "@/shared/time";
import {
  progressRangeStart,
  roundKg,
  type BodyweightProgressPoint,
  type CardioProgressPoint,
  type ExerciseProgress,
  type HistoryExercise,
  type HistorySession,
  type ProgressRange,
  type WeightedProgressPoint,
  type WorkoutHistoryPage,
} from "@/shared/workouts/progress";
import type { RecordMode } from "@/shared/exercises";
import { effectiveDuration } from "@/shared/workouts";

import { ownerTimeZone, type Executor } from "./service";
import { hasResultSql } from "./targets";

/**
 * The sets that count (spec 6.7 "working sets", B-012 `hasResult`): working sets
 * with a result, over the `ws` / `se` aliases.
 */
const COUNTED: SQL = sql`ws.kind = 'working' AND ${hasResultSql(sql`ws`, sql`se`)}`;

const num = (value: unknown): number => Number(value);
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

type SessionTotals = {
  id: string;
  startedAt: Date;
  volume: number;
  maxWeight: number | null;
  reps: number;
  maxAdded: number | null;
  /** Cardio: seconds of every counted entry. */
  duration: number;
  /** Cardio: metres of the entries with a distance (`null` when none has one), and their seconds. */
  distance: number | null;
  pacedDuration: number;
};

/**
 * Per completed session of `ownerId` started in `[start, end)`: the totals of
 * the counted sets of the entries of `exerciseId` recorded as `recordMode`
 * (the snapshot, like the targets of B-013). Sessions without a counted set
 * have no row. Volume uses each entry's side multiplier snapshot; numeric
 * arithmetic keeps it exact.
 */
async function sessionTotals(
  db: Executor,
  ownerId: string,
  exerciseId: string,
  recordMode: RecordMode,
  start: Date | null,
  end: Date,
): Promise<SessionTotals[]> {
  const lower = start ? sql`AND s.started_at >= ${start.toISOString()}::timestamptz` : sql``;
  const rows = await db.execute<{
    id: string;
    started_at: Date | string;
    volume: string | number | null;
    max_weight: string | number | null;
    reps: string | number | null;
    max_added: string | number | null;
    duration: string | number;
    distance: string | number | null;
    paced_duration: string | number;
  }>(sql`
    SELECT s.id, s.started_at,
      coalesce(sum(ws.weight_kg * ws.reps * se.side_multiplier_snapshot), 0)::text AS volume,
      max(ws.weight_kg)::text AS max_weight,
      coalesce(sum(ws.reps), 0)::text AS reps,
      max(ws.added_weight_kg)::text AS max_added,
      coalesce(sum(ws.duration_seconds), 0)::text AS duration,
      sum(ws.distance_m)::text AS distance,
      coalesce(sum(ws.duration_seconds) FILTER (WHERE ws.distance_m IS NOT NULL), 0)::text AS paced_duration
    FROM workout_sessions s
    JOIN workout_session_exercises se ON se.session_id = s.id AND se.owner_id = ${ownerId}
    JOIN workout_sets ws ON ws.session_exercise_id = se.id AND ws.owner_id = ${ownerId}
    WHERE s.owner_id = ${ownerId}
      AND s.status = 'completed'
      AND se.exercise_id = ${exerciseId}
      AND se.record_mode_snapshot = ${recordMode}
      AND ${COUNTED}
      ${lower}
      AND s.started_at < ${end.toISOString()}::timestamptz
    GROUP BY s.id, s.started_at
    ORDER BY s.started_at, s.id
  `);
  return [...rows].map((row) => ({
    id: row.id,
    startedAt: new Date(row.started_at),
    volume: num(row.volume),
    maxWeight: numOrNull(row.max_weight),
    reps: num(row.reps),
    maxAdded: numOrNull(row.max_added),
    duration: num(row.duration),
    distance: numOrNull(row.distance),
    pacedDuration: num(row.paced_duration),
  }));
}

const maxOf = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));

/**
 * Exercise progress of `ownerId` for one exercise (spec 6.7), or `null` when the
 * exercise is neither common nor the owner's. One point per local date of the
 * owner's time zone (a session belongs to the day it started, as in the legacy app)
 * with every completed session of that day folded in, oldest first.
 * Only days with a counted set have a point. The window is the last N days
 * up to today in the owner's zone, or everything up to today for `all`.
 */
export async function getExerciseProgress(
  db: Executor,
  ownerId: string,
  exerciseId: string,
  range: ProgressRange,
  now: Date = new Date(),
): Promise<ExerciseProgress | null> {
  const [exercise] = await db
    .select()
    .from(exercises)
    .where(and(eq(exercises.id, exerciseId), or(isNull(exercises.ownerId), eq(exercises.ownerId, ownerId))));
  if (!exercise) return null;

  const timeZone = await ownerTimeZone(db, ownerId);
  const today = todayIn(timeZone, now);
  const from = progressRangeStart(range, today);
  const totals = await sessionTotals(
    db,
    ownerId,
    exercise.id,
    exercise.recordMode,
    from ? localDayRange(from, timeZone).start : null,
    localDayRange(today, timeZone).end,
  );

  const byDate = new Map<string, SessionTotals[]>();
  for (const session of totals) {
    const date = toLocalDate(session.startedAt, timeZone);
    byDate.set(date, [...(byDate.get(date) ?? []), session]);
  }

  const base = {
    exercise: { id: exercise.id, name: exercise.name, archived: exercise.archivedAt !== null },
    range,
    today,
    from,
  };
  if (exercise.recordMode === "weighted") {
    const points: WeightedProgressPoint[] = [...byDate].map(([date, sessions]) => ({
      date,
      sessionIds: sessions.map((s) => s.id),
      totalVolumeKg: roundKg(sessions.reduce((sum, s) => sum + s.volume, 0)),
      maxWeightKg: sessions.reduce<number | null>((max, s) => maxOf(max, s.maxWeight), null) ?? 0,
    }));
    return { ...base, recordMode: "weighted", points };
  }
  if (exercise.recordMode === "cardio") {
    const points: CardioProgressPoint[] = [...byDate].map(([date, sessions]) => {
      const distance = sessions.reduce<number | null>((sum, s) => (s.distance === null ? sum : (sum ?? 0) + s.distance), null);
      const pacedDuration = sessions.reduce((sum, s) => sum + s.pacedDuration, 0);
      return {
        date,
        sessionIds: sessions.map((s) => s.id),
        totalDurationSeconds: sessions.reduce((sum, s) => sum + s.duration, 0),
        totalDistanceM: distance,
        averagePaceSecondsPerKm: distance === null ? null : Math.round((pacedDuration * 1000) / distance),
      };
    });
    return { ...base, recordMode: "cardio", points };
  }
  const points: BodyweightProgressPoint[] = [...byDate].map(([date, sessions]) => ({
    date,
    sessionIds: sessions.map((s) => s.id),
    totalReps: sessions.reduce((sum, s) => sum + s.reps, 0),
    maxAddedWeightKg: sessions.reduce<number | null>((max, s) => maxOf(max, s.maxAdded), null),
  }));
  return { ...base, recordMode: "bodyweight", points };
}

// ---------------------------------------------------------------------------
// History

/**
 * `<start in microseconds since the epoch>_<session id>` of the last item of
 * a page; the next page starts after it. Microseconds, not an ISO string:
 * `started_at` keeps microseconds and a millisecond cursor would skip or
 * repeat sessions started within the same millisecond.
 */
export type HistoryCursor = { micros: string; id: string };

const CURSOR = /^(0|[1-9]\d{0,16})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export const formatHistoryCursor = (cursor: HistoryCursor) => `${cursor.micros}_${cursor.id}`;

/** The parts of a cursor, or `null` when it is not one `formatHistoryCursor` makes. */
export function parseHistoryCursor(cursor: string): HistoryCursor | null {
  const match = CURSOR.exec(cursor);
  return match ? { micros: match[1]!, id: match[2]! } : null;
}

/**
 * The completed sessions of `ownerId`, newest start first (then id), `limit`
 * per page after `cursor` (spec 6.6 history). Each with its local start date and,
 * per exercise in display order, the counted sets and their volume (weighted),
 * reps (bodyweight) or time and distance (cardio). Sessions in progress are not history, and neither
 * is a completed one left without a recorded working set by a correction
 * (spec 6.6 "do not save an empty session to history", QA-4): it stays on its day's
 * screen, which offers to delete it.
 */
export async function listWorkoutHistory(
  db: Executor,
  ownerId: string,
  options: { cursor: HistoryCursor | null; limit: number },
): Promise<WorkoutHistoryPage> {
  const after = options.cursor
    ? sql`AND (s.started_at, s.id) < ('epoch'::timestamptz + ${options.cursor.micros}::bigint * interval '1 microsecond', ${options.cursor.id}::uuid)`
    : sql``;
  const sessions = [
    ...(await db.execute<{ id: string; name: string; started_at: Date | string; ended_at: Date | string; duration_seconds: number | null; micros: string }>(sql`
      SELECT s.id, s.name, s.started_at, s.ended_at, s.duration_seconds, (extract(epoch FROM s.started_at) * 1000000)::bigint::text AS micros
      FROM workout_sessions s
      WHERE s.owner_id = ${ownerId} AND s.status = 'completed' ${after}
        AND EXISTS (
          SELECT 1 FROM workout_session_exercises se
          JOIN workout_sets ws ON ws.session_exercise_id = se.id AND ws.owner_id = ${ownerId}
          WHERE se.owner_id = ${ownerId} AND se.session_id = s.id AND ${COUNTED}
        )
      ORDER BY s.started_at DESC, s.id DESC
      LIMIT ${options.limit + 1}
    `)),
  ].map((row) => ({
    id: row.id,
    name: row.name,
    startedAt: new Date(row.started_at),
    endedAt: new Date(row.ended_at),
    enteredSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
    micros: String(row.micros),
  }));
  const more = sessions.length > options.limit;
  const page = sessions.slice(0, options.limit);
  if (page.length === 0) return { items: [], nextCursor: null };

  const ids = sql.join(
    page.map((s) => sql`${s.id}::uuid`),
    sql`, `,
  );
  const entries = await db.execute<{
    session_id: string;
    exercise_id: string | null;
    name: string;
    record_mode: RecordMode;
    sets: string | number;
    volume: string | number;
    reps: string | number;
    duration: string | number;
    distance: string | number | null;
  }>(sql`
    SELECT se.session_id, se.exercise_id, se.name_snapshot AS name,
      se.record_mode_snapshot AS record_mode,
      count(ws.id) FILTER (WHERE ${COUNTED}) AS sets,
      coalesce(sum(ws.weight_kg * ws.reps * se.side_multiplier_snapshot) FILTER (WHERE ${COUNTED}), 0)::text AS volume,
      coalesce(sum(ws.reps) FILTER (WHERE ${COUNTED}), 0) AS reps,
      coalesce(sum(ws.duration_seconds) FILTER (WHERE ${COUNTED}), 0) AS duration,
      sum(ws.distance_m) FILTER (WHERE ${COUNTED}) AS distance
    FROM workout_session_exercises se
    LEFT JOIN workout_sets ws ON ws.session_exercise_id = se.id AND ws.owner_id = ${ownerId}
    WHERE se.owner_id = ${ownerId} AND se.session_id IN (${ids})
    GROUP BY se.id
    ORDER BY se.session_id, se.position
  `);
  const bySession = new Map<string, HistoryExercise[]>(page.map((s) => [s.id, []]));
  for (const row of entries) {
    const mode = row.record_mode;
    bySession.get(row.session_id)?.push({
      exerciseId: row.exercise_id,
      name: row.name,
      recordMode: mode,
      workingSets: num(row.sets),
      totalVolumeKg: mode === "weighted" ? roundKg(num(row.volume)) : null,
      totalReps: mode === "bodyweight" ? num(row.reps) : null,
      totalDurationSeconds: mode === "cardio" ? num(row.duration) : null,
      totalDistanceM: mode === "cardio" ? numOrNull(row.distance) : null,
    });
  }

  const timeZone = await ownerTimeZone(db, ownerId);
  const items: HistorySession[] = page.map((s) => {
    const exercises = bySession.get(s.id) ?? [];
    // The counted cardio time per exercise is the sum of its working entries' times.
    const duration = effectiveDuration(
      s.enteredSeconds,
      exercises.map((e) => ({ recordMode: e.recordMode, sets: [{ kind: "working" as const, durationSeconds: e.totalDurationSeconds }] })),
    );
    return {
      id: s.id,
      name: s.name,
      date: toLocalDate(s.startedAt, timeZone),
      startedAt: s.startedAt.toISOString(),
      endedAt: s.endedAt.toISOString(),
      durationSeconds: duration?.seconds ?? null,
      exercises,
    };
  });
  return { items, nextCursor: more ? formatHistoryCursor(page.at(-1)!) : null };
}
