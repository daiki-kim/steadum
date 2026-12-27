import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";

import { workoutSessionExercises, workoutSessions, workoutSets } from "@/server/db/schema";
import type { RecordMode } from "@/shared/exercises";
import { hasResult } from "@/shared/workouts";

import type { Executor } from "./service";

/** One working set to aim for: the values of a set recorded last time (spec 6.5). */
export type TargetSet = {
  weightKg: number | null;
  reps: number | null;
  addedWeightKg: number | null;
  assistanceWeightKg: number | null;
  /** Cardio (WK-3): the duration and distance of last time's entry; null for strength. */
  durationSeconds: number | null;
  distanceM: number | null;
};

/** The target of one exercise of a session. */
export type ExerciseTarget = {
  sessionExerciseId: string;
  exerciseId: string | null;
  /** The completed session the sets come from; `null` exactly when `sets` is empty. */
  source: { sessionId: string; startedAt: string } | null;
  /** In display order; `[]` when the exercise has no previous result. */
  sets: TargetSet[];
};

/** `GET /api/v1/workout-sessions/[id]/targets`: one item per exercise of the session, in display order. */
export type SessionTargets = { items: ExerciseTarget[] };

/**
 * `hasResult` of `src/shared/workouts` in SQL, over a `workout_sets` alias and
 * its `workout_session_exercises` alias. Used to pick the source session; a
 * test runs the same table of sets through both definitions.
 */
export function hasResultSql(set: SQL, entry: SQL): SQL {
  return sql`(CASE WHEN ${entry}.record_mode_snapshot = 'cardio' THEN ${set}.duration_seconds IS NOT NULL
    ELSE ${set}.reps IS NOT NULL AND (${entry}.record_mode_snapshot = 'bodyweight' OR ${set}.weight_kg IS NOT NULL) END)`;
}

const keyOf = (exerciseId: string, recordMode: RecordMode) => `${exerciseId}:${recordMode}`;

type Source = { sessionId: string; startedAt: Date };

/**
 * For each (exercise, record mode), `ownerId`'s latest completed session
 * started before `before` (not `excludeId`) whose entries of that exercise
 * have a working set with a result. One LATERAL ... LIMIT 1 per exercise: it
 * walks `workout_sessions_owner_started_idx` backwards and stops at the
 * first match instead of reading the whole history.
 */
async function latestSources(
  db: Executor,
  ownerId: string,
  excludeId: string,
  before: Date,
  keys: { exerciseId: string; recordMode: RecordMode }[],
): Promise<Map<string, Source>> {
  const ids = sql.join(
    keys.map((key) => sql`${key.exerciseId}::uuid`),
    sql`, `,
  );
  const modes = sql.join(
    keys.map((key) => sql`${key.recordMode}::text`),
    sql`, `,
  );
  const rows = await db.execute<{
    exercise_id: string;
    record_mode: RecordMode;
    session_id: string;
    started_at: Date | string;
  }>(sql`
    SELECT k.exercise_id, k.record_mode, src.id AS session_id, src.started_at
    FROM unnest(ARRAY[${ids}], ARRAY[${modes}]) AS k(exercise_id, record_mode)
    CROSS JOIN LATERAL (
      SELECT s.id, s.started_at
      FROM workout_sessions s
      WHERE s.owner_id = ${ownerId}
        AND s.status = 'completed'
        AND s.id <> ${excludeId}
        AND s.started_at < ${before.toISOString()}::timestamptz
        AND EXISTS (
          SELECT 1
          FROM workout_session_exercises se
          JOIN workout_sets ws ON ws.session_exercise_id = se.id AND ws.owner_id = ${ownerId}
          WHERE se.session_id = s.id
            AND se.owner_id = ${ownerId}
            AND se.exercise_id = k.exercise_id
            AND se.record_mode_snapshot = k.record_mode
            AND ws.kind = 'working'
            AND ${hasResultSql(sql`ws`, sql`se`)}
        )
      ORDER BY s.started_at DESC, s.id DESC
      LIMIT 1
    ) src
  `);
  return new Map(
    [...rows].map((row) => [keyOf(row.exercise_id, row.record_mode), { sessionId: row.session_id, startedAt: new Date(row.started_at) }]),
  );
}

/**
 * The targets of `ownerId`'s session `sessionId` (spec 6.5), or `null` when
 * the session is not the owner's. Read-only: nothing is written, the result
 * sets stay empty until the screen copies a target or the owner types one.
 *
 * Only a session started from a template has targets. For each of its
 * exercises (by catalog id, record mode equal to the entry's snapshot) the
 * source is the owner's latest completed session started before this one
 * whose entries of that exercise have a working set with a result; ordered
 * by `started_at` then id. The k-th entry of an exercise in this session gets
 * the working sets with a result of the k-th entry of the same exercise in
 * the source (display order) among the entries that have such a set, or
 * nothing when the source has fewer of them.
 */
export async function getSessionTargets(db: Executor, ownerId: string, sessionId: string): Promise<ExerciseTarget[] | null> {
  const [session] = await db
    .select({
      id: workoutSessions.id,
      templateId: workoutSessions.templateId,
      startedAt: workoutSessions.startedAt,
    })
    .from(workoutSessions)
    .where(and(eq(workoutSessions.id, sessionId), eq(workoutSessions.ownerId, ownerId)));
  if (!session) return null;

  const entries = await db
    .select({
      id: workoutSessionExercises.id,
      exerciseId: workoutSessionExercises.exerciseId,
      recordMode: workoutSessionExercises.recordModeSnapshot,
    })
    .from(workoutSessionExercises)
    .where(and(eq(workoutSessionExercises.sessionId, session.id), eq(workoutSessionExercises.ownerId, ownerId)))
    .orderBy(asc(workoutSessionExercises.position));

  const keys = new Map<string, { exerciseId: string; recordMode: RecordMode }>();
  for (const entry of entries) {
    if (entry.exerciseId)
      keys.set(keyOf(entry.exerciseId, entry.recordMode), {
        exerciseId: entry.exerciseId,
        recordMode: entry.recordMode,
      });
  }

  /** Per key: the source and the result sets of each of its entries there, in display order. */
  const occurrences = new Map<string, { source: Source; entries: TargetSet[][] }>();
  if (session.templateId !== null && keys.size > 0) {
    const sources = await latestSources(db, ownerId, session.id, session.startedAt, [...keys.values()]);
    if (sources.size > 0) {
      const sourceEntries = await db
        .select({
          id: workoutSessionExercises.id,
          sessionId: workoutSessionExercises.sessionId,
          exerciseId: workoutSessionExercises.exerciseId,
          recordMode: workoutSessionExercises.recordModeSnapshot,
        })
        .from(workoutSessionExercises)
        .where(
          and(
            eq(workoutSessionExercises.ownerId, ownerId),
            inArray(workoutSessionExercises.sessionId, [...new Set([...sources.values()].map((source) => source.sessionId))]),
            inArray(workoutSessionExercises.exerciseId, [...new Set([...keys.values()].map((key) => key.exerciseId))]),
          ),
        )
        .orderBy(asc(workoutSessionExercises.position));
      const setsOf = new Map<string, TargetSet[]>();
      for (const entry of sourceEntries) {
        if (entry.exerciseId === null) continue;
        const key = keyOf(entry.exerciseId, entry.recordMode);
        const source = sources.get(key);
        if (!source || source.sessionId !== entry.sessionId) continue;
        const sets: TargetSet[] = [];
        setsOf.set(entry.id, sets);
        const found = occurrences.get(key) ?? { source, entries: [] };
        found.entries.push(sets);
        occurrences.set(key, found);
      }
      if (setsOf.size > 0) {
        const rows = await db
          .select({
            entryId: workoutSets.sessionExerciseId,
            kind: workoutSets.kind,
            weightKg: workoutSets.weightKg,
            reps: workoutSets.reps,
            addedWeightKg: workoutSets.addedWeightKg,
            assistanceWeightKg: workoutSets.assistanceWeightKg,
            durationSeconds: workoutSets.durationSeconds,
            distanceM: workoutSets.distanceM,
            recordMode: workoutSessionExercises.recordModeSnapshot,
          })
          .from(workoutSets)
          .innerJoin(
            workoutSessionExercises,
            and(eq(workoutSessionExercises.id, workoutSets.sessionExerciseId), eq(workoutSessionExercises.ownerId, ownerId)),
          )
          .where(and(eq(workoutSets.ownerId, ownerId), inArray(workoutSets.sessionExerciseId, [...setsOf.keys()])))
          .orderBy(asc(workoutSets.position));
        for (const row of rows) {
          if (row.kind !== "working" || !hasResult(row, row.recordMode)) continue;
          setsOf.get(row.entryId)?.push({
            weightKg: row.weightKg,
            reps: row.reps,
            addedWeightKg: row.addedWeightKg,
            assistanceWeightKg: row.assistanceWeightKg,
            durationSeconds: row.durationSeconds,
            distanceM: row.distanceM,
          });
        }
      }
    }
  }

  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const empty: ExerciseTarget = {
      sessionExerciseId: entry.id,
      exerciseId: entry.exerciseId,
      source: null,
      sets: [],
    };
    if (!entry.exerciseId) return empty;
    const key = keyOf(entry.exerciseId, entry.recordMode);
    const k = seen.get(key) ?? 0;
    seen.set(key, k + 1);
    const found = occurrences.get(key);
    // Only source entries with a working set with a result count as occurrences (a warm-up-only entry is skipped).
    const sets = found?.entries.filter((candidate) => candidate.length > 0)[k];
    if (!found || !sets || sets.length === 0) return empty;
    return {
      ...empty,
      source: {
        sessionId: found.source.sessionId,
        startedAt: found.source.startedAt.toISOString(),
      },
      sets: sets.map((set) => ({ ...set })),
    };
  });
}
