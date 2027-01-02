import { and, asc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";

import { setHasResultSql } from "@/server/aggregates/contributions";
import type { Database } from "@/server/db/client";
import {
  exercises,
  profiles,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplates,
} from "@/server/db/schema";
import {
  HttpError,
  notFound,
  postgresError,
  updateVersioned,
  validationFailed,
  versionConflict,
  type FieldErrors,
  type Transaction,
} from "@/server/http";
import type { RecordMode, SideMultiplier } from "@/shared/exercises";
import { compareDate, localDateTimeToInstant, localDayRange, localTimeOf, normalizeTimeZone, todayIn } from "@/shared/time";
import { effectiveDuration, FUTURE_TIME_MESSAGE, hasResult } from "@/shared/workouts";

import {
  SESSION_EXERCISES_MAX,
  SETS_PER_EXERCISE_MAX,
  type AddExercise,
  type AddSet,
  type SessionExercise,
  type StartSession,
  type UpdateSession,
  type UpdateSessionExercise,
  type UpdateSet,
  type WorkoutSession,
  type WorkoutSet,
} from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

type SessionRow = typeof workoutSessions.$inferSelect;
type EntryRow = typeof workoutSessionExercises.$inferSelect;
type SetRow = typeof workoutSets.$inferSelect;

/** Zone used when the owner has no profile row yet (the `profiles.timezone` default). */
const DEFAULT_TIME_ZONE = "Asia/Tokyo";

/**
 * Where rows are parked while a list is reordered: positions are unique per
 * parent and the constraint is not DEFERRABLE, so a reorder moves every row
 * out of the way first and then to its final position (B-002).
 */
const PARK_OFFSET = 1_000_000;

// ---------------------------------------------------------------------------
// Conditions. Every child condition names the parent *and* the owner.

function sessionOwnedBy(ownerId: string, id: string): SQL {
  return and(eq(workoutSessions.id, id), eq(workoutSessions.ownerId, ownerId))!;
}

function entryOf(ownerId: string, sessionId: string, entryId: string): SQL {
  return and(
    eq(workoutSessionExercises.id, entryId),
    eq(workoutSessionExercises.sessionId, sessionId),
    eq(workoutSessionExercises.ownerId, ownerId),
  )!;
}

function entriesOf(ownerId: string, sessionId: string): SQL {
  return and(eq(workoutSessionExercises.sessionId, sessionId), eq(workoutSessionExercises.ownerId, ownerId))!;
}

function setsOf(ownerId: string, entryId: string): SQL {
  return and(eq(workoutSets.sessionExerciseId, entryId), eq(workoutSets.ownerId, ownerId))!;
}

function setOf(ownerId: string, entryId: string, setId: string): SQL {
  return and(eq(workoutSets.id, setId), setsOf(ownerId, entryId))!;
}

// ---------------------------------------------------------------------------
// Representation

function presentSet(row: SetRow): WorkoutSet {
  return {
    id: row.id,
    kind: row.kind,
    weightKg: row.weightKg,
    reps: row.reps,
    addedWeightKg: row.addedWeightKg,
    assistanceWeightKg: row.assistanceWeightKg,
    durationSeconds: row.durationSeconds,
    distanceM: row.distanceM,
    version: row.version,
  };
}

function presentEntry(row: EntryRow, sets: WorkoutSet[]): SessionExercise {
  return {
    id: row.id,
    exerciseId: row.exerciseId,
    name: row.nameSnapshot,
    recordMode: row.recordModeSnapshot,
    sideMultiplier: row.sideMultiplierSnapshot as SideMultiplier,
    sets,
    version: row.version,
  };
}

function presentSession(row: SessionRow, entries: SessionExercise[]): WorkoutSession {
  const duration = effectiveDuration(row.durationSeconds, entries);
  return {
    id: row.id,
    templateId: row.templateId,
    name: row.name,
    note: row.note,
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    durationSeconds: duration?.seconds ?? null,
    durationSource: duration?.source ?? null,
    exercises: entries,
    version: row.version,
  };
}

/** The sets of the given entries, each list in display order. */
async function setsByEntry(db: Executor, ownerId: string, entryIds: string[]): Promise<Map<string, WorkoutSet[]>> {
  const byEntry = new Map<string, WorkoutSet[]>(entryIds.map((id) => [id, []]));
  if (entryIds.length === 0) return byEntry;
  const rows = await db
    .select()
    .from(workoutSets)
    .where(and(inArray(workoutSets.sessionExerciseId, entryIds), eq(workoutSets.ownerId, ownerId)))
    .orderBy(asc(workoutSets.sessionExerciseId), asc(workoutSets.position));
  for (const row of rows) byEntry.get(row.sessionExerciseId)?.push(presentSet(row));
  return byEntry;
}

async function presentSessions(db: Executor, ownerId: string, rows: SessionRow[]): Promise<WorkoutSession[]> {
  if (rows.length === 0) return [];
  const entries = await db
    .select()
    .from(workoutSessionExercises)
    .where(
      and(
        inArray(
          workoutSessionExercises.sessionId,
          rows.map((row) => row.id),
        ),
        eq(workoutSessionExercises.ownerId, ownerId),
      ),
    )
    .orderBy(asc(workoutSessionExercises.sessionId), asc(workoutSessionExercises.position));
  const sets = await setsByEntry(
    db,
    ownerId,
    entries.map((entry) => entry.id),
  );
  const bySession = new Map<string, SessionExercise[]>(rows.map((row) => [row.id, []]));
  for (const entry of entries) bySession.get(entry.sessionId)?.push(presentEntry(entry, sets.get(entry.id) ?? []));
  return rows.map((row) => presentSession(row, bySession.get(row.id) ?? []));
}

async function readSession(db: Executor, ownerId: string, id: string): Promise<WorkoutSession | undefined> {
  const [row] = await db.select().from(workoutSessions).where(sessionOwnedBy(ownerId, id));
  if (!row) return undefined;
  const [session] = await presentSessions(db, ownerId, [row]);
  return session;
}

async function readEntry(db: Executor, ownerId: string, sessionId: string, entryId: string): Promise<SessionExercise | undefined> {
  const [row] = await db.select().from(workoutSessionExercises).where(entryOf(ownerId, sessionId, entryId));
  if (!row) return undefined;
  return presentEntry(row, (await setsByEntry(db, ownerId, [row.id])).get(row.id) ?? []);
}

async function readSet(db: Executor, ownerId: string, entryId: string, setId: string): Promise<WorkoutSet | undefined> {
  const [row] = await db.select().from(workoutSets).where(setOf(ownerId, entryId, setId));
  return row && presentSet(row);
}

// ---------------------------------------------------------------------------
// Reads

/** The owner's time zone, or Asia/Tokyo without a (valid) profile zone. Shared with the progress aggregates. */
export async function ownerTimeZone(db: Executor, ownerId: string): Promise<string> {
  const [profile] = await db.select({ timezone: profiles.timezone }).from(profiles).where(eq(profiles.ownerId, ownerId));
  // A zone Intl no longer knows must not turn every read into a 500.
  return (profile && normalizeTimeZone(profile.timezone)) ?? DEFAULT_TIME_ZONE;
}

/**
 * The sessions `ownerId` started on local date `date` (the owner's time zone,
 * a legacy decision: a session belongs to the day it started), active ones
 * included, in start order.
 */
export async function listSessionsOn(db: Executor, ownerId: string, date: string): Promise<WorkoutSession[]> {
  const { start, end } = localDayRange(date, await ownerTimeZone(db, ownerId));
  const rows = await db
    .select()
    .from(workoutSessions)
    .where(and(eq(workoutSessions.ownerId, ownerId), gte(workoutSessions.startedAt, start), lt(workoutSessions.startedAt, end)))
    .orderBy(asc(workoutSessions.startedAt), asc(workoutSessions.id));
  return presentSessions(db, ownerId, rows);
}

/** The owner's session in progress (there is at most one), or `null`. */
export async function getActiveSession(db: Executor, ownerId: string): Promise<WorkoutSession | null> {
  const rows = await db
    .select()
    .from(workoutSessions)
    .where(and(eq(workoutSessions.ownerId, ownerId), eq(workoutSessions.status, "active")));
  const [session] = await presentSessions(db, ownerId, rows);
  return session ?? null;
}

/** One of `ownerId`'s sessions (active or completed), or `null`. */
export async function getSession(db: Executor, ownerId: string, id: string): Promise<WorkoutSession | null> {
  return (await readSession(db, ownerId, id)) ?? null;
}

// ---------------------------------------------------------------------------
// Session

function activeSessionExists(current: WorkoutSession): HttpError {
  return new HttpError(409, "active_session_exists", "Another session is already in progress.", { current });
}

/**
 * Locks the catalog rows to snapshot, `FOR KEY SHARE`, and returns those that
 * are common or `ownerId`'s own. The lock conflicts with the `FOR UPDATE` an
 * exercise edit takes before its usage check (B-010): either the edit waits
 * for this session and then sees the usage, or this read waits for the edit
 * and snapshots the committed values. Without it the snapshot could hold the
 * values from before an edit that committed in between.
 */
async function lockExercisesForSnapshot(db: Executor, ownerId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, typeof exercises.$inferSelect>();
  const rows = await db
    .select()
    .from(exercises)
    .where(and(inArray(exercises.id, ids), or(isNull(exercises.ownerId), eq(exercises.ownerId, ownerId))))
    .for("key share");
  return new Map(rows.map((row) => [row.id, row]));
}

function snapshotOf(exercise: typeof exercises.$inferSelect) {
  return {
    exerciseId: exercise.id,
    nameSnapshot: exercise.name,
    recordModeSnapshot: exercise.recordMode,
    sideMultiplierSnapshot: exercise.sideMultiplier,
  };
}

/**
 * Starts a session for `ownerId` (spec 6.4): empty, or from one of the owner's
 * templates, whose exercises are snapshotted in order (archived templates and
 * exercises allowed: a legacy decision). Another owner's or an unknown
 * template is a 404. With a session already in progress this is a 409
 * `active_session_exists` carrying that session in `error.current`, also when
 * a concurrent start wins the one-active-per-owner unique index.
 *
 * `startedOn` (WK-6) logs it on a past local date of the owner's zone, at
 * the current local clock time there (`now`); today is the same as omitting
 * it, and a later date is a 422 on `startedOn`, checked before the 409.
 */
export async function startSession(db: Executor, ownerId: string, body: StartSession, now: Date = new Date()): Promise<WorkoutSession> {
  let startedAt: Date | SQL = sql`now()`;
  if (body.startedOn !== undefined) {
    const timeZone = await ownerTimeZone(db, ownerId);
    const order = compareDate(body.startedOn, todayIn(timeZone, now));
    if (order > 0) throw validationFailed({ startedOn: "Must not be after today." });
    if (order < 0) startedAt = localDateTimeToInstant(body.startedOn, localTimeOf(now, timeZone, true), timeZone);
  }

  const existing = await getActiveSession(db, ownerId);
  if (existing) throw activeSessionExists(existing);

  let templateName: string | undefined;
  let snapshots: ReturnType<typeof snapshotOf>[] = [];
  if (body.templateId !== undefined) {
    const [template] = await db
      .select()
      .from(workoutTemplates)
      .where(and(eq(workoutTemplates.id, body.templateId), eq(workoutTemplates.ownerId, ownerId)));
    if (!template) throw notFound();
    templateName = template.name;
    const rows = await db
      .select({ exerciseId: workoutTemplateExercises.exerciseId })
      .from(workoutTemplateExercises)
      .where(and(eq(workoutTemplateExercises.templateId, template.id), eq(workoutTemplateExercises.ownerId, ownerId)))
      .orderBy(asc(workoutTemplateExercises.position));
    const locked = await lockExercisesForSnapshot(
      db,
      ownerId,
      rows.map((row) => row.exerciseId),
    );
    snapshots = rows.flatMap((row) => {
      const exercise = locked.get(row.exerciseId);
      return exercise ? [snapshotOf(exercise)] : [];
    });
  }

  let session: SessionRow | undefined;
  try {
    // A savepoint: a lost race on the unique index must not abort the outer transaction.
    session = await db.transaction(async (sp) => {
      const [row] = await sp
        .insert(workoutSessions)
        .values({
          ownerId,
          templateId: body.templateId ?? null,
          name: body.name ?? templateName ?? "",
          status: "active",
          startedAt,
        })
        .returning();
      return row;
    });
  } catch (error) {
    const pg = postgresError(error);
    if (pg?.code === "23505" && pg.constraint_name === "workout_one_active_per_owner") {
      const winner = await getActiveSession(db, ownerId);
      if (winner) throw activeSessionExists(winner);
    }
    throw error;
  }
  if (!session) throw new Error("workout session insert returned nothing");

  if (snapshots.length > 0) {
    await db
      .insert(workoutSessionExercises)
      .values(snapshots.map((snapshot, position) => ({ ownerId, sessionId: session.id, position, ...snapshot })));
  }
  return (await readSession(db, ownerId, session.id))!;
}

/**
 * The final order of a reorder: the listed ids first, then the children the
 * list left out, in their current order (so a child added from another tab
 * after the client read the list is kept, at the end). An id that is not a
 * child of this parent is a 422 on `field`.
 */
function finalOrder(current: string[], listed: string[], field: string): string[] {
  const known = new Set(current);
  if (listed.some((id) => !known.has(id))) throw validationFailed({ [field]: "Must only contain ids of this list." });
  const named = new Set(listed);
  return [...listed, ...current.filter((id) => !named.has(id))];
}

async function reorderEntries(db: Executor, ownerId: string, sessionId: string, listed: string[]): Promise<void> {
  const current = await db
    .select({ id: workoutSessionExercises.id })
    .from(workoutSessionExercises)
    .where(entriesOf(ownerId, sessionId))
    .orderBy(asc(workoutSessionExercises.position));
  const order = finalOrder(
    current.map((row) => row.id),
    listed,
    "exerciseOrder",
  );
  if (order.length === 0) return;
  await db
    .update(workoutSessionExercises)
    .set({ position: sql`${workoutSessionExercises.position} + ${PARK_OFFSET}` })
    .where(entriesOf(ownerId, sessionId));
  const cases = sql.join(
    order.map((id, position) => sql`WHEN ${id}::uuid THEN ${position}::integer`),
    sql` `,
  );
  await db
    .update(workoutSessionExercises)
    .set({ position: sql`CASE ${workoutSessionExercises.id} ${cases} END` })
    .where(entriesOf(ownerId, sessionId));
}

async function reorderSets(db: Executor, ownerId: string, entryId: string, listed: string[]): Promise<void> {
  const current = await db
    .select({ id: workoutSets.id })
    .from(workoutSets)
    .where(setsOf(ownerId, entryId))
    .orderBy(asc(workoutSets.position));
  const order = finalOrder(
    current.map((row) => row.id),
    listed,
    "setOrder",
  );
  if (order.length === 0) return;
  await db
    .update(workoutSets)
    .set({ position: sql`${workoutSets.position} + ${PARK_OFFSET}` })
    .where(setsOf(ownerId, entryId));
  const cases = sql.join(
    order.map((id, position) => sql`WHEN ${id}::uuid THEN ${position}::integer`),
    sql` `,
  );
  await db
    .update(workoutSets)
    .set({ position: sql`CASE ${workoutSets.id} ${cases} END` })
    .where(setsOf(ownerId, entryId));
}

/** Whether session `sessionId` has a working set with a result entered (spec 6.6). */
async function hasRecordedWorkingSet(db: Executor, ownerId: string, sessionId: string): Promise<boolean> {
  const rows = await db
    .select({
      recordMode: workoutSessionExercises.recordModeSnapshot,
      weightKg: workoutSets.weightKg,
      reps: workoutSets.reps,
      durationSeconds: workoutSets.durationSeconds,
    })
    .from(workoutSets)
    .innerJoin(
      workoutSessionExercises,
      and(eq(workoutSessionExercises.id, workoutSets.sessionExerciseId), eq(workoutSessionExercises.ownerId, workoutSets.ownerId)),
    )
    .where(and(entriesOf(ownerId, sessionId), eq(workoutSets.kind, "working")));
  return rows.some((row) => hasResult(row, row.recordMode));
}

/**
 * Whether `ownerId` has a completed session other than `sessionId` with a working set that has a result: what the
 * workout map counts (spec 11.2, `setHasResultSql`), as Today's 最初の記録 reads it.
 */
async function hasOtherCompletedRecord(db: Executor, ownerId: string, sessionId: string): Promise<boolean> {
  const other = db
    .select({ one: sql`1` })
    .from(workoutSets)
    .innerJoin(
      workoutSessionExercises,
      and(eq(workoutSessionExercises.id, workoutSets.sessionExerciseId), eq(workoutSessionExercises.ownerId, ownerId)),
    )
    .innerJoin(workoutSessions, and(eq(workoutSessions.id, workoutSessionExercises.sessionId), eq(workoutSessions.ownerId, ownerId)))
    .where(
      and(
        eq(workoutSets.ownerId, ownerId),
        sql`${workoutSessions.id} <> ${sessionId}`,
        eq(workoutSessions.status, "completed"),
        eq(workoutSets.kind, "working"),
        setHasResultSql,
      ),
    );
  const [row] = await db.execute<{ found: boolean }>(sql`SELECT EXISTS (${other}) AS found`);
  return row?.found === true;
}

/**
 * How far ahead of the server clock a corrected time may be: a client clock
 * that runs slightly fast must not turn "now" into a 422.
 */
export const CLOCK_SKEW_MS = 60_000;

/** `startedAt` / `endedAt` later than now (plus `CLOCK_SKEW_MS`) are 422: a record cannot be in the future. */
function futureTimes(times: { startedAt?: string; endedAt?: string }, now: number = Date.now()): FieldErrors {
  const fields: FieldErrors = {};
  for (const [field, value] of Object.entries(times)) {
    if (value !== undefined && Date.parse(value) > now + CLOCK_SKEW_MS) fields[field] = FUTURE_TIME_MESSAGE;
  }
  return fields;
}

/**
 * Edits / completes / reorders `ownerId`'s session `id` (spec 6.4, 6.6).
 *
 * - `version` is in the WHERE of the session UPDATE (409 `version_conflict`
 *   with the latest session otherwise). Only changes to the session row
 *   itself bump it: adding, editing or removing exercises and sets does not
 *   (they carry their own versions), so an autosaved name or note never
 *   conflicts with the owner's own set edits.
 * - `status: "completed"` sets `ended_at` (now, unless `endedAt` is sent; an
 *   already completed session keeps its end) and is a 422 `no_recorded_sets`
 *   when no working set has a result: an empty session is not kept as history.
 * - `startedAt` / `endedAt` correct the times (the start may move past the
 *   completion time, WK-6); the CHECK constraint refuses an end on an active
 *   session (422 on the field). `durationSeconds` sets (or, `null`, clears)
 *   the entered duration; completing never sets one.
 * - `firstOfKind` (MOTION-3) is true only when this request moved the session
 *   from active to completed and the owner has no other completed session
 *   with a working set that has a result. Re-sending `status: "completed"`
 *   to a completed session, and every other edit, is false. It is read in
 *   this transaction without a per-owner lock (the weaker rule: two sessions
 *   completed in overlapping transactions can both be first).
 */
export async function updateSession(
  db: Executor,
  ownerId: string,
  id: string,
  changes: UpdateSession,
): Promise<WorkoutSession & { firstOfKind: boolean }> {
  const { version, status, exerciseOrder, startedAt, endedAt, ...values } = changes;
  const future = futureTimes({ startedAt, endedAt });
  if (Object.keys(future).length > 0) throw validationFailed(future);
  const end =
    endedAt !== undefined ? new Date(endedAt) : status === "completed" ? sql`COALESCE(${workoutSessions.endedAt}, now())` : undefined;
  let firstOfKind = false;
  const session = await updateVersioned({
    update: async () => {
      // The status before this request, read under the row lock the UPDATE below takes anyway.
      const [before] =
        status === "completed"
          ? await db
              .select({ status: workoutSessions.status })
              .from(workoutSessions)
              .where(and(sessionOwnedBy(ownerId, id), eq(workoutSessions.version, version)))
              .for("update")
          : [];
      const [updated] = await db
        .update(workoutSessions)
        .set({
          ...values,
          status,
          startedAt: startedAt === undefined ? undefined : new Date(startedAt),
          endedAt: end,
          version: sql`${workoutSessions.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(and(sessionOwnedBy(ownerId, id), eq(workoutSessions.version, version)))
        .returning();
      if (!updated) return undefined;
      if (status === "completed" && !(await hasRecordedWorkingSet(db, ownerId, id))) {
        throw new HttpError(422, "no_recorded_sets", "A session needs at least one working set with a result to be completed.", {
          fields: { status: "No working set has a result." },
        });
      }
      if (exerciseOrder !== undefined) await reorderEntries(db, ownerId, id, exerciseOrder);
      firstOfKind = before?.status === "active" && !(await hasOtherCompletedRecord(db, ownerId, id));
      return readSession(db, ownerId, id);
    },
    load: () => readSession(db, ownerId, id),
    represent: (latest) => latest,
  });
  return { ...session, firstOfKind };
}

/**
 * Deletes `ownerId`'s session `id` with its exercises and sets (a physical
 * delete: a legacy decision). `version` is the session row's version, in the
 * DELETE's WHERE: a stale one is a 409 `version_conflict` with the latest
 * session. Changes to exercises and sets do not bump it (see `updateSession`),
 * so a set added from another device is not detected by this check.
 */
export async function deleteSession(db: Executor, ownerId: string, id: string, version: number): Promise<void> {
  const deleted = await db
    .delete(workoutSessions)
    .where(and(sessionOwnedBy(ownerId, id), eq(workoutSessions.version, version)))
    .returning({ id: workoutSessions.id });
  if (deleted.length === 0) await refuseDelete(() => readSession(db, ownerId, id));
}

/** After a versioned DELETE matched nothing: 404 if the row is not the owner's, else 409 with the latest row. */
async function refuseDelete(load: () => Promise<unknown>): Promise<never> {
  const latest = await load();
  if (latest === undefined) throw notFound();
  throw versionConflict(latest);
}

// ---------------------------------------------------------------------------
// Exercises and sets of a session

/**
 * Locks `ownerId`'s session `sessionId` (else 404). Every change to a
 * session's exercises or sets takes this lock first, so positions are
 * assigned one change at a time, and a completion check never races a set
 * being added or removed. The session's version is not changed.
 */
async function lockSession(db: Executor, ownerId: string, sessionId: string): Promise<SessionRow> {
  const [row] = await db.select().from(workoutSessions).where(sessionOwnedBy(ownerId, sessionId)).for("update");
  if (!row) throw notFound();
  return row;
}

async function findEntry(db: Executor, ownerId: string, sessionId: string, entryId: string): Promise<EntryRow> {
  const [row] = await db.select().from(workoutSessionExercises).where(entryOf(ownerId, sessionId, entryId));
  if (!row) throw notFound();
  return row;
}

function tooMany(field: string, max: number): HttpError {
  return validationFailed({ [field]: `At most ${max} are allowed.` }, "The list is full.");
}

/**
 * Appends exercise `exerciseId` to the session, with a snapshot of its name,
 * record mode and side multiplier (spec 6.4). The same exercise may be added
 * more than once. Only common or own exercises (archived included); anything
 * else is the unknown-id 404.
 */
export async function addExercise(db: Executor, ownerId: string, sessionId: string, body: AddExercise): Promise<SessionExercise> {
  await lockSession(db, ownerId, sessionId);
  const positions = await db
    .select({ count: sql<number>`count(*)::int`, max: sql<number | null>`max(${workoutSessionExercises.position})` })
    .from(workoutSessionExercises)
    .where(entriesOf(ownerId, sessionId));
  const { count, max } = positions[0] ?? { count: 0, max: null };
  if (count >= SESSION_EXERCISES_MAX) throw tooMany("exerciseId", SESSION_EXERCISES_MAX);

  const exercise = (await lockExercisesForSnapshot(db, ownerId, [body.exerciseId])).get(body.exerciseId);
  if (!exercise) throw notFound();
  const [row] = await db
    .insert(workoutSessionExercises)
    .values({ ownerId, sessionId, position: (max ?? -1) + 1, ...snapshotOf(exercise) })
    .returning();
  if (!row) throw new Error("session exercise insert returned nothing");
  return presentEntry(row, []);
}

/** Reorders the sets of a session exercise (`setOrder`), version-checked on the session exercise row. */
export async function updateSessionExercise(
  db: Executor,
  ownerId: string,
  sessionId: string,
  entryId: string,
  changes: UpdateSessionExercise,
): Promise<SessionExercise> {
  await lockSession(db, ownerId, sessionId);
  return updateVersioned({
    update: async () => {
      const [updated] = await db
        .update(workoutSessionExercises)
        .set({ version: sql`${workoutSessionExercises.version} + 1`, updatedAt: sql`now()` })
        .where(and(entryOf(ownerId, sessionId, entryId), eq(workoutSessionExercises.version, changes.version)))
        .returning();
      if (!updated) return undefined;
      if (changes.setOrder !== undefined) await reorderSets(db, ownerId, entryId, changes.setOrder);
      return readEntry(db, ownerId, sessionId, entryId);
    },
    load: () => readEntry(db, ownerId, sessionId, entryId),
    represent: (latest) => latest,
  });
}

/** Removes an exercise (with its sets) from the session; `version` is the session exercise's (409 when stale). */
export async function removeSessionExercise(
  db: Executor,
  ownerId: string,
  sessionId: string,
  entryId: string,
  version: number,
): Promise<void> {
  await lockSession(db, ownerId, sessionId);
  const deleted = await db
    .delete(workoutSessionExercises)
    .where(and(entryOf(ownerId, sessionId, entryId), eq(workoutSessionExercises.version, version)))
    .returning({ id: workoutSessionExercises.id });
  if (deleted.length === 0) await refuseDelete(() => readEntry(db, ownerId, sessionId, entryId));
}

type SetValues = Pick<SetRow, "kind" | "weightKg" | "reps" | "addedWeightKg" | "assistanceWeightKg" | "durationSeconds" | "distanceM">;

const STRENGTH_FIELDS = ["weightKg", "reps", "addedWeightKg", "assistanceWeightKg"] as const;
const CARDIO_FIELDS = ["durationSeconds", "distanceM"] as const;

/**
 * The record-mode rules of a set (spec 6.2) on its values after the change:
 * weighted records a weight and no added / assistance weight; bodyweight records no
 * weight, and added and assistance weight are never both set; cardio records a
 * duration and a distance only, always as a working set (WK-3), and strength
 * sets never hold them. Errors name the keys the request sent where it
 * matters (the added / assistance pair).
 */
function checkSet(values: SetValues, recordMode: RecordMode, sent: ReadonlySet<string>): FieldErrors {
  const fields: FieldErrors = {};
  if (recordMode === "cardio") {
    for (const key of STRENGTH_FIELDS) {
      if (values[key] !== null) fields[key] = "Cardio exercises record a duration and a distance instead.";
    }
    if (values.kind !== "working") fields.kind = "Cardio entries are always working sets.";
    return fields;
  }
  for (const key of CARDIO_FIELDS) {
    if (values[key] !== null) fields[key] = "Only cardio exercises record a duration or a distance.";
  }
  if (recordMode === "weighted") {
    if (values.addedWeightKg !== null) fields.addedWeightKg = "Only bodyweight exercises record an added weight.";
    if (values.assistanceWeightKg !== null) fields.assistanceWeightKg = "Only bodyweight exercises record an assistance weight.";
  } else {
    if (values.weightKg !== null) fields.weightKg = "Bodyweight exercises record added or assistance weight instead.";
    if (values.addedWeightKg !== null && values.assistanceWeightKg !== null) {
      const message = "Added and assistance weight cannot both be set.";
      if (sent.has("addedWeightKg")) fields.addedWeightKg = message;
      if (sent.has("assistanceWeightKg")) fields.assistanceWeightKg = message;
    }
  }
  return fields;
}

/** Appends a set to a session exercise (values optional: an empty set is filled in later). */
export async function addSet(db: Executor, ownerId: string, sessionId: string, entryId: string, values: AddSet): Promise<WorkoutSet> {
  await lockSession(db, ownerId, sessionId);
  const entry = await findEntry(db, ownerId, sessionId, entryId);
  const fields = checkSet(values, entry.recordModeSnapshot, new Set(["weightKg", "addedWeightKg", "assistanceWeightKg"]));
  if (Object.keys(fields).length > 0) throw validationFailed(fields);

  const [positions] = await db
    .select({ count: sql<number>`count(*)::int`, max: sql<number | null>`max(${workoutSets.position})` })
    .from(workoutSets)
    .where(setsOf(ownerId, entryId));
  if ((positions?.count ?? 0) >= SETS_PER_EXERCISE_MAX) throw tooMany("_root", SETS_PER_EXERCISE_MAX);
  const [row] = await db
    .insert(workoutSets)
    .values({ ownerId, sessionExerciseId: entryId, position: (positions?.max ?? -1) + 1, ...values })
    .returning();
  if (!row) throw new Error("workout set insert returned nothing");
  return presentSet(row);
}

/**
 * Partially updates a set (omitted keys keep their value, `null` clears it),
 * version-checked on the set row: the session screen autosaves each field of
 * a set as its own request on this path, so they chain on one version.
 */
export async function updateSet(
  db: Executor,
  ownerId: string,
  sessionId: string,
  entryId: string,
  setId: string,
  changes: UpdateSet,
): Promise<WorkoutSet> {
  await lockSession(db, ownerId, sessionId);
  const entry = await findEntry(db, ownerId, sessionId, entryId);
  const { version, ...values } = changes;
  const [locked] = await db.select().from(workoutSets).where(setOf(ownerId, entryId, setId)).for("update");
  if (!locked) throw notFound();
  if (locked.version === version) {
    const sent = new Set(Object.keys(values).filter((key) => values[key as keyof typeof values] !== undefined));
    const merged: SetValues = {
      kind: values.kind ?? locked.kind,
      weightKg: values.weightKg === undefined ? locked.weightKg : values.weightKg,
      reps: values.reps === undefined ? locked.reps : values.reps,
      addedWeightKg: values.addedWeightKg === undefined ? locked.addedWeightKg : values.addedWeightKg,
      assistanceWeightKg: values.assistanceWeightKg === undefined ? locked.assistanceWeightKg : values.assistanceWeightKg,
      durationSeconds: values.durationSeconds === undefined ? locked.durationSeconds : values.durationSeconds,
      distanceM: values.distanceM === undefined ? locked.distanceM : values.distanceM,
    };
    const fields = checkSet(merged, entry.recordModeSnapshot, sent);
    if (Object.keys(fields).length > 0) throw validationFailed(fields);
  }
  return updateVersioned({
    update: async () => {
      const [updated] = await db
        .update(workoutSets)
        .set({ ...values, version: sql`${workoutSets.version} + 1`, updatedAt: sql`now()` })
        .where(and(setOf(ownerId, entryId, setId), eq(workoutSets.version, version)))
        .returning();
      return updated && presentSet(updated);
    },
    load: () => readSet(db, ownerId, entryId, setId),
    represent: (latest) => latest,
  });
}

/** Removes a set; `version` is the set's (409 when stale). */
export async function removeSet(
  db: Executor,
  ownerId: string,
  sessionId: string,
  entryId: string,
  setId: string,
  version: number,
): Promise<void> {
  await lockSession(db, ownerId, sessionId);
  await findEntry(db, ownerId, sessionId, entryId);
  const deleted = await db
    .delete(workoutSets)
    .where(and(setOf(ownerId, entryId, setId), eq(workoutSets.version, version)))
    .returning({ id: workoutSets.id });
  if (deleted.length === 0) await refuseDelete(() => readSet(db, ownerId, entryId, setId));
}
