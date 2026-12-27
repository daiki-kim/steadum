import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { exercises, profiles, workoutSessionExercises, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { hasResultSql, type SessionTargets, type WorkoutSession } from "@/server/workouts";
import type { RecordMode } from "@/shared/exercises";
import { hasResult } from "@/shared/workouts";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner } from "../http/support";
import { addEntry, addSetTo, api, createCustomExercise, createTemplate, PATH, routes, startEmpty, db } from "./support";

const BENCH = catalogId("exercise", "barbell-bench-press");
const SQUAT = catalogId("exercise", "barbell-back-squat");
const PULL_UP = catalogId("exercise", "pull-up");
const DEADLIFT = catalogId("exercise", "deadlift");

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

const targetsOf = (owner: string, id: string) => call(routes.targets, `${PATH}/${id}/targets`, { owner, params: { id } });

async function targets(owner: string, id: string): Promise<SessionTargets> {
  const response = await targetsOf(owner, id);
  expect(response.status).toBe(200);
  return response.json as unknown as SessionTargets;
}

type SetValues = {
  kind?: "warmup" | "working";
  weightKg?: number | null;
  reps?: number | null;
  addedWeightKg?: number | null;
  assistanceWeightKg?: number | null;
};

/**
 * Records a completed session of `owner`: started at `startedAt`, ended at
 * `endedAt` (default: one hour later), one entry per item in order.
 */
async function completed(
  owner: string,
  startedAt: string,
  entries: { exerciseId: string; sets: SetValues[] }[],
  endedAt: string = new Date(Date.parse(startedAt) + 3_600_000).toISOString(),
): Promise<WorkoutSession> {
  const session = await startEmpty(owner);
  for (const entry of entries) {
    const added = await addEntry(owner, session.id, entry.exerciseId);
    for (const set of entry.sets) await addSetTo(owner, session.id, added.id, set);
  }
  const response = await api.patch(owner, session.id, {
    version: session.version,
    status: "completed",
    startedAt,
    endedAt,
  });
  expect(response.status).toBe(200);
  return response.json as unknown as WorkoutSession;
}

async function startFromTemplate(owner: string, exerciseIds: string[]): Promise<WorkoutSession> {
  const template = await createTemplate(owner, "胸の日", exerciseIds);
  const response = await api.start(owner, { templateId: template.id });
  expect(response.status).toBe(201);
  return response.json as unknown as WorkoutSession;
}

const working = (weightKg: number | null, reps: number | null) => ({
  kind: "working" as const,
  weightKg,
  reps,
});
const target = (weightKg: number | null, reps: number | null) => ({
  weightKg,
  reps,
  addedWeightKg: null,
  assistanceWeightKg: null,
  durationSeconds: null,
  distanceM: null,
});

describe("GET /api/v1/workout-sessions/[id]/targets (spec 6.5)", () => {
  it("gives each exercise of a template session the working sets of its latest completed session, results empty", async () => {
    const owner = await createOwner();
    const previous = await completed(owner, "2026-03-01T09:00:00Z", [
      {
        exerciseId: BENCH,
        sets: [{ kind: "warmup", weightKg: 40, reps: 10 }, working(60, 8), working(62.5, 6)],
      },
      { exerciseId: SQUAT, sets: [working(100, 5)] },
    ]);
    const session = await startFromTemplate(owner, [BENCH, SQUAT]);

    // The actuals start empty: starting creates no sets.
    expect(session.exercises.map((entry) => entry.sets)).toEqual([[], []]);

    const body = await targets(owner, session.id);
    expect(body.items).toEqual([
      {
        sessionExerciseId: session.exercises[0]!.id,
        exerciseId: BENCH,
        source: {
          sessionId: previous.id,
          startedAt: "2026-03-01T09:00:00.000Z",
        },
        sets: [target(60, 8), target(62.5, 6)],
      },
      {
        sessionExerciseId: session.exercises[1]!.id,
        exerciseId: SQUAT,
        source: {
          sessionId: previous.id,
          startedAt: "2026-03-01T09:00:00.000Z",
        },
        sets: [target(100, 5)],
      },
    ]);

    // Reading the targets writes nothing: the session still has no sets.
    expect(((await api.get(owner, session.id)).json as unknown as WorkoutSession).exercises.map((entry) => entry.sets)).toEqual([[], []]);
  });

  it("leaves an exercise never recorded before with an empty target (not zeros)", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const session = await startFromTemplate(owner, [BENCH, DEADLIFT]);
    const [bench, deadlift] = (await targets(owner, session.id)).items;
    expect(bench!.sets).toEqual([target(60, 8)]);
    expect(deadlift).toEqual({
      sessionExerciseId: session.exercises[1]!.id,
      exerciseId: DEADLIFT,
      source: null,
      sets: [],
    });
  });

  it("is empty for every exercise when the owner has no history", async () => {
    const owner = await createOwner();
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items).toEqual([
      {
        sessionExerciseId: session.exercises[0]!.id,
        exerciseId: BENCH,
        source: null,
        sets: [],
      },
    ]);
  });

  it("never uses another owner's sessions, even a later one with the same common exercise", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    await completed(other, "2026-03-05T09:00:00Z", [
      { exerciseId: BENCH, sets: [working(140, 1)] },
      { exerciseId: SQUAT, sets: [working(200, 1)] },
    ]);
    const session = await startFromTemplate(owner, [BENCH, SQUAT]);
    const [bench, squat] = (await targets(owner, session.id)).items;
    expect(bench!.sets).toEqual([target(60, 8)]);
    expect(squat).toMatchObject({ source: null, sets: [] });
  });

  it("is the unknown-id 404 for another owner's session and for an unknown id", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await completed(other, "2026-03-01T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const session = await startFromTemplate(other, [BENCH]);
    const theirs = await targetsOf(owner, session.id);
    const unknown = await targetsOf(owner, crypto.randomUUID());
    expect(theirs.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(theirs.json).toEqual(unknown.json);
  });

  it("picks the latest session by start time, including two sessions on the same local day", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "Asia/Tokyo" }).onConflictDoNothing();
    // 2026-03-10 09:00 and 18:00 JST: the same local day.
    await completed(owner, "2026-03-10T00:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const evening = await completed(owner, "2026-03-10T09:00:00Z", [{ exerciseId: BENCH, sets: [working(65, 5)] }]);
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]).toMatchObject({
      source: { sessionId: evening.id },
      sets: [target(65, 5)],
    });
  });

  it("orders by the instant across a local midnight, not by the local or UTC date", async () => {
    const owner = await createOwner();
    // 23:50 JST on 3/10 (14:50Z), then 00:10 JST on 3/11 (15:10Z): same UTC date, different local dates.
    await completed(owner, "2026-03-10T14:50:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const afterMidnight = await completed(owner, "2026-03-10T15:10:00Z", [{ exerciseId: BENCH, sets: [working(70, 3)] }]);
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]).toMatchObject({
      source: { sessionId: afterMidnight.id },
      sets: [target(70, 3)],
    });
  });

  it("uses the start time, not the end time: a long earlier session that ended last is not the latest", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-10T08:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }], "2026-03-10T12:00:00Z");
    const later = await completed(owner, "2026-03-10T09:00:00Z", [{ exerciseId: BENCH, sets: [working(65, 5)] }], "2026-03-10T09:30:00Z");
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]).toMatchObject({
      source: { sessionId: later.id },
    });
  });

  it("chooses the source per exercise: each exercise's own latest session", async () => {
    const owner = await createOwner();
    const first = await completed(owner, "2026-03-01T09:00:00Z", [
      { exerciseId: BENCH, sets: [working(60, 8)] },
      { exerciseId: SQUAT, sets: [working(100, 5)] },
    ]);
    const second = await completed(owner, "2026-03-03T09:00:00Z", [{ exerciseId: BENCH, sets: [working(62.5, 8)] }]);
    const session = await startFromTemplate(owner, [BENCH, SQUAT]);
    const [bench, squat] = (await targets(owner, session.id)).items;
    expect(bench).toMatchObject({
      source: { sessionId: second.id },
      sets: [target(62.5, 8)],
    });
    expect(squat).toMatchObject({
      source: { sessionId: first.id },
      sets: [target(100, 5)],
    });
  });

  it("excludes warm-ups and working sets without a result; a session with none of them is skipped", async () => {
    const owner = await createOwner();
    const older = await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    // The latest bench entry only has warm-ups and unfinished working sets (another exercise completes the session).
    await completed(owner, "2026-03-05T09:00:00Z", [
      {
        exerciseId: BENCH,
        sets: [{ kind: "warmup", weightKg: 40, reps: 10 }, working(60, null), working(null, 8)],
      },
      { exerciseId: SQUAT, sets: [working(100, 5)] },
    ]);
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]).toMatchObject({
      source: { sessionId: older.id },
      sets: [target(60, 8)],
    });
  });

  it("drops the unfinished sets of the chosen session but keeps its recorded ones in order", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-05T09:00:00Z", [
      {
        exerciseId: BENCH,
        sets: [working(60, 8), working(60, null), { kind: "warmup", weightKg: 20, reps: 10 }, working(0, 0)],
      },
    ]);
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]!.sets).toEqual([target(60, 8), target(0, 0)]);
  });

  it("follows the display order of the sets after a reorder, not the order they were added", async () => {
    const owner = await createOwner();
    const source = await completed(owner, "2026-03-05T09:00:00Z", [
      {
        exerciseId: BENCH,
        sets: [working(60, 8), working(70, 5), working(80, 3)],
      },
    ]);
    const entry = source.exercises[0]!;
    const [a, b, c] = entry.sets;
    const response = await api.patchExercise(owner, source.id, entry.id, {
      version: entry.version,
      setOrder: [c!.id, a!.id, b!.id],
    });
    expect(response.status).toBe(200);
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]!.sets).toEqual([target(80, 3), target(60, 8), target(70, 5)]);
  });

  it("breaks a tie of equal start times by the larger session id", async () => {
    const owner = await createOwner();
    const one = await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const two = await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: BENCH, sets: [working(70, 5)] }]);
    const winner = one.id > two.id ? one : two;
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]).toMatchObject({
      source: { sessionId: winner.id },
    });
  });

  it("copies bodyweight sets with their added or assistance weight", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-05T09:00:00Z", [
      {
        exerciseId: PULL_UP,
        sets: [
          { kind: "working", reps: 8, addedWeightKg: 10 },
          { kind: "working", reps: 6, assistanceWeightKg: 15.5 },
          { kind: "working", reps: 5 },
        ],
      },
    ]);
    const session = await startFromTemplate(owner, [PULL_UP]);
    expect((await targets(owner, session.id)).items[0]!.sets).toEqual([
      { weightKg: null, reps: 8, addedWeightKg: 10, assistanceWeightKg: null, durationSeconds: null, distanceM: null },
      {
        weightKg: null,
        reps: 6,
        addedWeightKg: null,
        assistanceWeightKg: 15.5,
        durationSeconds: null,
        distanceM: null,
      },
      {
        weightKg: null,
        reps: 5,
        addedWeightKg: null,
        assistanceWeightKg: null,
        durationSeconds: null,
        distanceM: null,
      },
    ]);
  });

  it("matches the k-th entry of an exercise to the k-th entry of it in the source, in display order", async () => {
    const owner = await createOwner();
    const source = await completed(owner, "2026-03-05T09:00:00Z", [
      { exerciseId: BENCH, sets: [working(60, 10)] },
      { exerciseId: SQUAT, sets: [working(100, 5)] },
      { exerciseId: BENCH, sets: [working(80, 3), working(80, 2)] },
    ]);
    // Reorder so the display order differs from the order the entries were added: heavy bench first.
    const [light, squat, heavy] = source.exercises;
    const reordered = await api.patch(owner, source.id, {
      version: source.version,
      exerciseOrder: [heavy!.id, squat!.id, light!.id],
    });
    expect(reordered.status).toBe(200);
    const session = await startFromTemplate(owner, [BENCH]);
    const again = await addEntry(owner, session.id, BENCH);
    const items = (await targets(owner, session.id)).items;
    expect(items.map((item) => item.sessionExerciseId)).toEqual([session.exercises[0]!.id, again.id]);
    expect(items.map((item) => item.sets)).toEqual([[target(80, 3), target(80, 2)], [target(60, 10)]]);
  });

  it("counts only source entries with a recorded working set: a warm-up-only entry does not take the first place", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-05T09:00:00Z", [
      { exerciseId: BENCH, sets: [{ kind: "warmup", weightKg: 40, reps: 10 }, working(60, null)] },
      { exerciseId: BENCH, sets: [working(60, 8)] },
    ]);
    const session = await startFromTemplate(owner, [BENCH]);
    const again = await addEntry(owner, session.id, BENCH);
    const items = (await targets(owner, session.id)).items;
    expect(items.map((item) => item.sets)).toEqual([[target(60, 8)], []]);
    expect(items[1]).toEqual({ sessionExerciseId: again.id, exerciseId: BENCH, source: null, sets: [] });
  });

  it("leaves the extra entries empty when the source has fewer entries of the exercise", async () => {
    const owner = await createOwner();
    const source = await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const session = await startFromTemplate(owner, [BENCH]);
    const again = await addEntry(owner, session.id, BENCH);
    expect((await targets(owner, session.id)).items).toEqual([
      {
        sessionExerciseId: session.exercises[0]!.id,
        exerciseId: BENCH,
        source: { sessionId: source.id, startedAt: "2026-03-05T09:00:00.000Z" },
        sets: [target(60, 8)],
      },
      {
        sessionExerciseId: again.id,
        exerciseId: BENCH,
        source: null,
        sets: [],
      },
    ]);
  });

  it("never uses a session in progress, even one whose start was corrected to before the session asked about", async () => {
    const owner = await createOwner();
    const template = await createTemplate(owner, "脚の日", [SQUAT]);
    const older = await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: SQUAT, sets: [working(100, 5)] }]);
    const started = (await api.start(owner, { templateId: template.id })).json as unknown as WorkoutSession;
    await addSetTo(owner, started.id, started.exercises[0]!.id, working(105, 5));
    const done = (
      await api.patch(owner, started.id, {
        version: started.version,
        status: "completed",
        startedAt: "2026-03-05T09:00:00Z",
        endedAt: "2026-03-05T10:00:00Z",
      })
    ).json as unknown as WorkoutSession;
    // A session in progress, moved back to 3/3 (between the two completed ones), with a recorded working set.
    const active = await startEmpty(owner);
    const entry = await addEntry(owner, active.id, SQUAT);
    await addSetTo(owner, active.id, entry.id, working(200, 1));
    expect(
      (
        await api.patch(owner, active.id, {
          version: active.version,
          startedAt: "2026-03-03T09:00:00Z",
        })
      ).status,
    ).toBe(200);
    expect((await targets(owner, done.id)).items[0]).toMatchObject({
      source: { sessionId: older.id },
      sets: [target(100, 5)],
    });
  });

  it("covers archived exercises (matched by catalog id)", async () => {
    const owner = await createOwner();
    const custom = await createCustomExercise(owner, {
      name: "ケーブルフライ",
    });
    await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: custom.id, sets: [working(15, 12)] }]);
    const session = await startFromTemplate(owner, [custom.id]);
    await db.update(exercises).set({ archivedAt: new Date() }).where(eq(exercises.id, custom.id));
    expect((await targets(owner, session.id)).items[0]!.sets).toEqual([target(15, 12)]);
  });

  it("ignores a source entry recorded with another record mode", async () => {
    const owner = await createOwner();
    const older = await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const newer = await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: BENCH, sets: [working(70, 8)] }]);
    // Not reachable through the API (B-010 locks the record mode of a used exercise); legacy data could hold it.
    await db
      .update(workoutSessionExercises)
      .set({ recordModeSnapshot: "bodyweight" })
      .where(and(eq(workoutSessionExercises.sessionId, newer.id), eq(workoutSessionExercises.ownerId, owner)));
    const session = await startFromTemplate(owner, [BENCH]);
    expect((await targets(owner, session.id)).items[0]).toMatchObject({
      source: { sessionId: older.id },
      sets: [target(60, 8)],
    });
  });

  it("for a completed session, uses only sessions started before it (never itself or later ones)", async () => {
    const owner = await createOwner();
    const template = await createTemplate(owner, "脚の日", [SQUAT]);
    const first = await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: SQUAT, sets: [working(100, 5)] }]);
    const started = (await api.start(owner, { templateId: template.id })).json as unknown as WorkoutSession;
    await addSetTo(owner, started.id, started.exercises[0]!.id, working(105, 5));
    const done = (
      await api.patch(owner, started.id, {
        version: started.version,
        status: "completed",
        startedAt: "2026-03-03T09:00:00Z",
        endedAt: "2026-03-03T10:00:00Z",
      })
    ).json as unknown as WorkoutSession;
    await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: SQUAT, sets: [working(110, 5)] }]);
    expect((await targets(owner, done.id)).items[0]).toMatchObject({
      source: { sessionId: first.id },
      sets: [target(100, 5)],
    });
  });

  it("does not use a session started at the same instant as the session asked about", async () => {
    const owner = await createOwner();
    const template = await createTemplate(owner, "脚の日", [SQUAT]);
    const older = await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: SQUAT, sets: [working(100, 5)] }]);
    await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: SQUAT, sets: [working(110, 5)] }]);
    const started = (await api.start(owner, { templateId: template.id })).json as unknown as WorkoutSession;
    await addSetTo(owner, started.id, started.exercises[0]!.id, working(105, 5));
    const done = (
      await api.patch(owner, started.id, {
        version: started.version,
        status: "completed",
        startedAt: "2026-03-05T09:00:00Z",
        endedAt: "2026-03-05T10:00:00Z",
      })
    ).json as unknown as WorkoutSession;
    expect((await targets(owner, done.id)).items[0]).toMatchObject({ source: { sessionId: older.id } });
  });

  it("is empty for a session not started from a template (spec 6.5 applies to template starts)", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: BENCH, sets: [working(60, 8)] }]);
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, BENCH);
    expect((await targets(owner, session.id)).items).toEqual([
      {
        sessionExerciseId: entry.id,
        exerciseId: BENCH,
        source: null,
        sets: [],
      },
    ]);
  });

  it("includes exercises added to a template session after the start", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-05T09:00:00Z", [{ exerciseId: SQUAT, sets: [working(100, 5)] }]);
    const session = await startFromTemplate(owner, [BENCH]);
    const squat = await addEntry(owner, session.id, SQUAT);
    expect((await targets(owner, session.id)).items[1]).toMatchObject({
      sessionExerciseId: squat.id,
      sets: [target(100, 5)],
    });
  });
});

describe("hasResultSql", () => {
  it("agrees with the shared hasResult on every combination of weight and reps, for both record modes", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    // Cardio: tests/integration/workouts/cardio.test.ts.
    const entries: Record<Exclude<RecordMode, "cardio">, string> = {
      weighted: (await addEntry(owner, session.id, BENCH)).id,
      bodyweight: (await addEntry(owner, session.id, PULL_UP)).id,
    };
    const values: { weightKg: number | null; reps: number | null }[] = [
      { weightKg: 60, reps: 8 },
      { weightKg: 60, reps: null },
      { weightKg: null, reps: 8 },
      { weightKg: null, reps: null },
      { weightKg: 0, reps: 0 },
      { weightKg: 0, reps: null },
      { weightKg: null, reps: 0 },
    ];
    const cases = (["weighted", "bodyweight"] as const).flatMap((recordMode) => values.map((value) => ({ recordMode, ...value })));
    const inserted = await db
      .insert(workoutSets)
      .values(
        cases.map((item, i) => ({
          ownerId: owner,
          sessionExerciseId: entries[item.recordMode],
          position: i,
          weightKg: item.weightKg,
          reps: item.reps,
        })),
      )
      .returning({ id: workoutSets.id });
    const rows = await db.execute<{ id: string; ok: boolean }>(sql`
      SELECT ws.id, ${hasResultSql(sql`ws`, sql`se`)} AS ok
      FROM workout_sets ws JOIN workout_session_exercises se ON se.id = ws.session_exercise_id
      WHERE ws.owner_id = ${owner}
    `);
    const bySql = new Map([...rows].map((row) => [row.id, row.ok]));
    const expected = cases.map((item) => hasResult({ ...item, durationSeconds: null }, item.recordMode));
    expect(inserted.map((row) => bySql.get(row.id))).toEqual(expected);
    // Both outcomes occur, so the comparison is not vacuous.
    expect(new Set(expected)).toEqual(new Set([true, false]));
  });
});
