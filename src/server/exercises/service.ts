import { and, asc, eq, isNull, or, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { exercises, workoutSessionExercises } from "@/server/db/schema";
import { EXERCISE_CATEGORIES, type SideMultiplier } from "@/server/db/tables/enums";
import { HttpError, notFound, updateVersioned, validationFailed, type Transaction } from "@/server/http";
import { sideMultiplierFits } from "@/shared/exercises";

import { CARDIO_SIDE_ERROR, type CreateExercise, type Exercise, type ListExercisesQuery, type UpdateExercise } from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

type Row = typeof exercises.$inferSelect;

/** A common exercise, or one of `ownerId`'s own: everything the owner may read. */
function visibleTo(ownerId: string): SQL {
  return or(isNull(exercises.ownerId), eq(exercises.ownerId, ownerId))!;
}

/** Only `ownerId`'s own exercise `id`: the common catalog is never writable. */
function ownedBy(ownerId: string, id: string): SQL {
  return and(eq(exercises.id, id), eq(exercises.ownerId, ownerId))!;
}

/**
 * Whether `ownerId` has recorded the exercise in any session (its usage history).
 * The outer column is spelled out: inside a select list drizzle renders
 * `${exercises.id}` unqualified, which would bind to the subquery's own `id`.
 */
function inUseBy(ownerId: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${workoutSessionExercises}
    WHERE ${workoutSessionExercises.exerciseId} = "exercises"."id"
      AND ${workoutSessionExercises.ownerId} = ${ownerId}
  )`;
}

const columns = (ownerId: string) => ({ row: exercises, inUse: inUseBy(ownerId) });

function present(row: Row, inUse: boolean): Exercise {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    muscleTags: row.muscleTags,
    equipment: row.equipment,
    recordMode: row.recordMode,
    sideMultiplier: row.sideMultiplier as SideMultiplier,
    common: row.ownerId === null,
    archived: row.archivedAt !== null,
    inUse,
    version: row.version,
  };
}

const categoryRank = sql`array_position(ARRAY[${sql.join(
  EXERCISE_CATEGORIES.map((category) => sql`${category}`),
  sql`, `,
)}]::text[], ${exercises.category})`;

/**
 * The catalog as `ownerId` sees it: every common exercise plus the owner's
 * own, ordered by category (spec order) and name. Archived exercises are left
 * out unless `includeArchived` (they stay readable by id for past records).
 */
export async function listExercises(db: Executor, ownerId: string, query: ListExercisesQuery = {}): Promise<Exercise[]> {
  const conditions: SQL[] = [visibleTo(ownerId)];
  if (query.category) conditions.push(eq(exercises.category, query.category));
  if (query.equipment) conditions.push(eq(exercises.equipment, query.equipment));
  if (query.includeArchived !== "true") conditions.push(isNull(exercises.archivedAt));
  const rows = await db
    .select(columns(ownerId))
    .from(exercises)
    .where(and(...conditions))
    .orderBy(categoryRank, asc(exercises.name), asc(exercises.id));
  return rows.map(({ row, inUse }) => present(row, inUse));
}

/** One exercise `ownerId` may read (common or own, archived included), or `null`. */
export async function getExercise(db: Executor, ownerId: string, id: string): Promise<Exercise | null> {
  return (await readOne(db, ownerId, and(eq(exercises.id, id), visibleTo(ownerId))!)) ?? null;
}

async function readOne(db: Executor, ownerId: string, where: SQL): Promise<Exercise | undefined> {
  const [found] = await db.select(columns(ownerId)).from(exercises).where(where);
  return found && present(found.row, found.inUse);
}

/** Creates an exercise of `ownerId`'s own. */
export async function createExercise(db: Executor, ownerId: string, values: CreateExercise): Promise<Exercise> {
  const [row] = await db
    .insert(exercises)
    .values({ ownerId, ...values })
    .returning();
  if (!row) throw new Error("exercise insert returned nothing");
  return present(row, false);
}

function exerciseInUse(fields: Record<string, string>): HttpError {
  return new HttpError(
    422,
    "exercise_in_use",
    "The record mode and side multiplier of an exercise with recorded sessions cannot be changed.",
    { fields },
  );
}

/**
 * Edits / archives / restores `ownerId`'s own exercise `id` (spec 6.1).
 *
 * - A common exercise, another owner's or an unknown id is a 404 (the common
 *   catalog is read-only, and the answer must not reveal that it exists).
 * - `changes.version` must be the current version (it is in the UPDATE's
 *   WHERE), else 409 `version_conflict` with the latest exercise.
 * - A cardio exercise keeps side multiplier 1 (WK-3): a change that would
 *   leave a cardio exercise with 2 is a 422 on the key that was sent.
 * - Changing the record mode or side multiplier of an exercise with usage
 *   history is a 422 `exercise_in_use`. The row is locked `FOR UPDATE` first:
 *   that conflicts with the key-share lock a session's insert takes through
 *   its foreign key, so a session that starts using the exercise concurrently
 *   is either seen by the check or waits until this edit has committed.
 */
export async function updateExercise(db: Executor, ownerId: string, id: string, changes: UpdateExercise): Promise<Exercise> {
  const { version, archived, ...values } = changes;
  const owned = ownedBy(ownerId, id);

  if (values.recordMode !== undefined || values.sideMultiplier !== undefined) {
    const [locked] = await db.select().from(exercises).where(owned).for("update");
    if (!locked) throw notFound();
    const mode = values.recordMode ?? locked.recordMode;
    const side = values.sideMultiplier ?? (locked.sideMultiplier as SideMultiplier);
    if (!sideMultiplierFits(mode, side)) {
      throw validationFailed({ [values.sideMultiplier !== undefined ? "sideMultiplier" : "recordMode"]: CARDIO_SIDE_ERROR });
    }
    const fields: Record<string, string> = {};
    if (values.recordMode !== undefined && values.recordMode !== locked.recordMode) {
      fields.recordMode = "Cannot change once the exercise has been recorded.";
    }
    if (values.sideMultiplier !== undefined && values.sideMultiplier !== locked.sideMultiplier) {
      fields.sideMultiplier = "Cannot change once the exercise has been recorded.";
    }
    if (Object.keys(fields).length > 0 && (await hasHistory(db, id))) throw exerciseInUse(fields);
  }

  const archivedAt =
    archived === undefined ? undefined : archived ? sql`COALESCE(${exercises.archivedAt}, now())` : null;
  return updateVersioned({
    update: async () => {
      const [row] = await db
        .update(exercises)
        .set({ ...values, archivedAt, version: sql`${exercises.version} + 1`, updatedAt: sql`now()` })
        .where(and(owned, eq(exercises.version, version)))
        .returning();
      return row && present(row, await hasHistory(db, id));
    },
    load: () => readOne(db, ownerId, owned),
    represent: (latest) => latest,
  });
}

/** Whether any session has recorded exercise `id`. */
async function hasHistory(db: Executor, id: string): Promise<boolean> {
  const rows = await db
    .select({ id: workoutSessionExercises.id })
    .from(workoutSessionExercises)
    .where(eq(workoutSessionExercises.exerciseId, id))
    .limit(1);
  return rows.length > 0;
}
