import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { contributionRoutes, setHasResultSql } from "@/server/aggregates/contributions";
import { closeAllDbClients } from "@/server/db/client";
import { exercises, profiles, workoutSessionExercises, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { exerciseRoutes, type Exercise } from "@/server/exercises";
import { EXPORT_SCHEMA_VERSION, exportRoutes } from "@/server/export";
import { hasResultSql, workoutProgressRoutes, type SessionTargets, type WorkoutSession, type WorkoutSet } from "@/server/workouts";
import type { Contributions } from "@/shared/contributions";
import type { RecordMode } from "@/shared/exercises";
import { hasResult } from "@/shared/workouts";
import type { ExerciseProgress, WorkoutHistoryPage } from "@/shared/workouts/progress";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";
import { addEntry, addSetTo, api, createCustomExercise, createTemplate, db, PATH, routes, startEmpty } from "./support";

/**
 * WK-3: the cardio record format (spec 6.1, 6.2, 6.4, 6.5, 6.7, 11.2, 12.2).
 * A cardio entry is a set row with a duration (seconds) and an optional
 * distance (metres, 0.01 km steps); it is always a working set.
 */

const RUNNING = catalogId("exercise", "running");
const WALKING = catalogId("exercise", "walking");
const CYCLING = catalogId("exercise", "cycling");
const BENCH = catalogId("exercise", "barbell-bench-press");
const PULL_UP = catalogId("exercise", "pull-up");

const exerciseApi = exerciseRoutes(testAuth);
const progressApi = workoutProgressRoutes(testAuth);
const contributionApi = contributionRoutes(testAuth);
const exportApi = exportRoutes(testAuth);

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

type ErrorBody = { error: { code: string; fields?: Record<string, string> } };
const errorOf = (response: { json?: unknown }) => (response.json as unknown as ErrorBody).error;

function expectFields(response: { status: number; json?: unknown }, fields: string[]) {
  expect(response.status).toBe(422);
  expect(errorOf(response).code).toBe("validation_failed");
  expect(Object.keys(errorOf(response).fields ?? {}).sort()).toEqual([...fields].sort());
}

async function setsOf(owner: string, sessionId: string): Promise<WorkoutSet[][]> {
  const session = (await api.get(owner, sessionId)).json as unknown as WorkoutSession;
  return session.exercises.map((entry) => entry.sets);
}

type Values = Record<string, unknown>;

/** A completed session of `owner` from `startedAt` (one hour), one entry per item, completed through the API. */
async function completed(owner: string, startedAt: string, entries: { exerciseId: string; sets: Values[] }[]): Promise<WorkoutSession> {
  const session = await startEmpty(owner);
  for (const entry of entries) {
    const added = await addEntry(owner, session.id, entry.exerciseId);
    for (const set of entry.sets) await addSetTo(owner, session.id, added.id, set);
  }
  const endedAt = new Date(Date.parse(startedAt) + 3_600_000).toISOString();
  const response = await api.patch(owner, session.id, { version: session.version, status: "completed", startedAt, endedAt });
  expect(response.status, response.text).toBe(200);
  return response.json as unknown as WorkoutSession;
}

describe("catalog: the cardio category and record format (spec 6.1)", () => {
  it("offers Running, Walking and Cycling as common cardio presets, one side, listed under ?category=cardio", async () => {
    const owner = await createOwner();
    const response = await call(exerciseApi.list, "/api/v1/exercises?category=cardio", { owner });
    expect(response.status).toBe(200);
    const items = (response.json as unknown as { items: Exercise[] }).items;
    expect(items.map((e) => [e.id, e.name, e.category, e.recordMode, e.sideMultiplier, e.common])).toEqual([
      [CYCLING, "Cycling", "cardio", "cardio", 1, true],
      [RUNNING, "Running", "cardio", "cardio", 1, true],
      [WALKING, "Walking", "cardio", "cardio", 1, true],
    ]);
  });

  it("lists the cardio category after core and before other (spec order)", async () => {
    const owner = await createOwner();
    const items = ((await call(exerciseApi.list, "/api/v1/exercises", { owner })).json as unknown as { items: Exercise[] }).items;
    const categories = [...new Set(items.map((e) => e.category))];
    expect(categories).toEqual(["chest", "back", "legs", "shoulders", "arms", "core", "cardio", "other"]);
  });

  it("creates an own cardio exercise, and refuses a side multiplier of 2 for one (422, nothing stored)", async () => {
    const owner = await createOwner();
    const body = { name: "ローイングマシン", category: "cardio", equipment: "machine", recordMode: "cardio" };
    const created = await call(exerciseApi.create, "/api/v1/exercises", { method: "POST", owner, key: crypto.randomUUID(), body });
    expect(created.status, created.text).toBe(201);
    expect(created.json).toMatchObject({ category: "cardio", recordMode: "cardio", sideMultiplier: 1 });

    const twoSides = await call(exerciseApi.create, "/api/v1/exercises", {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { ...body, name: "両側", sideMultiplier: 2 },
    });
    expectFields(twoSides, ["sideMultiplier"]);
    const own = await db.select().from(exercises).where(eq(exercises.ownerId, owner));
    expect(own.map((row) => row.name)).toEqual(["ローイングマシン"]);
  });

  it("refuses switching a two-sided exercise to cardio, or a cardio one to two sides (422)", async () => {
    const owner = await createOwner();
    const twoSided = await createCustomExercise(owner, { sideMultiplier: 2 });
    const toCardio = await call(exerciseApi.update, `/api/v1/exercises/${twoSided.id}`, {
      method: "PATCH",
      owner,
      key: crypto.randomUUID(),
      body: { version: twoSided.version, recordMode: "cardio" },
      params: { id: twoSided.id },
    });
    expectFields(toCardio, ["recordMode"]);

    const cardio = await createCustomExercise(owner, { category: "cardio", recordMode: "cardio", equipment: "machine" });
    const toTwo = await call(exerciseApi.update, `/api/v1/exercises/${cardio.id}`, {
      method: "PATCH",
      owner,
      key: crypto.randomUUID(),
      body: { version: cardio.version, sideMultiplier: 2 },
      params: { id: cardio.id },
    });
    expectFields(toTwo, ["sideMultiplier"]);
    // Both together are consistent and allowed.
    const both = await call(exerciseApi.update, `/api/v1/exercises/${twoSided.id}`, {
      method: "PATCH",
      owner,
      key: crypto.randomUUID(),
      body: { version: twoSided.version, recordMode: "cardio", sideMultiplier: 1 },
      params: { id: twoSided.id },
    });
    expect(both.status, both.text).toBe(200);
  });
});

describe("cardio entries (spec 6.2)", () => {
  async function setup() {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const running = await addEntry(owner, session.id, RUNNING);
    const bench = await addEntry(owner, session.id, BENCH);
    const pullUp = await addEntry(owner, session.id, PULL_UP);
    return { owner, session, running, bench, pullUp };
  }

  it("stores a duration in seconds and an optional distance in metres, always as a working set", async () => {
    const { owner, session, running, bench } = await setup();
    expect(running).toMatchObject({ recordMode: "cardio", sideMultiplier: 1, name: "Running" });
    const withDistance = await addSetTo(owner, session.id, running.id, { durationSeconds: 1805, distanceM: 5010 });
    expect(withDistance).toMatchObject({ kind: "working", durationSeconds: 1805, distanceM: 5010, weightKg: null, reps: null });
    const timeOnly = await addSetTo(owner, session.id, running.id, { durationSeconds: 600 });
    expect(timeOnly).toMatchObject({ kind: "working", durationSeconds: 600, distanceM: null });
    // Strength sets carry the cardio keys as null.
    expect(await addSetTo(owner, session.id, bench.id, { weightKg: 60, reps: 8 })).toMatchObject({ durationSeconds: null, distanceM: null });

    const [row] = await db.select().from(workoutSets).where(eq(workoutSets.id, withDistance.id));
    expect(row).toMatchObject({ durationSeconds: 1805, distanceM: 5010, kind: "working" });
  });

  it.each([
    ["weightKg", 60],
    ["reps", 10],
    ["addedWeightKg", 5],
    ["assistanceWeightKg", 5],
  ])("refuses %s on a cardio entry, on create and on update (422 on the field, nothing stored)", async (field, value) => {
    const { owner, session, running } = await setup();
    expectFields(await api.addSet(owner, session.id, running.id, { durationSeconds: 600, [field]: value }), [field]);
    const set = await addSetTo(owner, session.id, running.id, { durationSeconds: 600 });
    expectFields(await api.patchSet(owner, session.id, running.id, set.id, { version: set.version, [field]: value }), [field]);
    expect(await setsOf(owner, session.id)).toMatchObject([[{ id: set.id, durationSeconds: 600, weightKg: null, reps: null, version: set.version }], [], []]);
  });

  it.each([
    ["durationSeconds", 600],
    ["distanceM", 1000],
  ])("refuses %s on weighted and bodyweight sets, on create and on update (422 on the field)", async (field, value) => {
    const { owner, session, bench, pullUp } = await setup();
    expectFields(await api.addSet(owner, session.id, bench.id, { weightKg: 60, reps: 8, [field]: value }), [field]);
    expectFields(await api.addSet(owner, session.id, pullUp.id, { reps: 8, [field]: value }), [field]);
    const set = await addSetTo(owner, session.id, bench.id, { weightKg: 60, reps: 8 });
    expectFields(await api.patchSet(owner, session.id, bench.id, set.id, { version: set.version, [field]: value }), [field]);
    const [row] = await db.select().from(workoutSets).where(eq(workoutSets.id, set.id));
    expect(row).toMatchObject({ durationSeconds: null, distanceM: null, version: set.version });
    expect((await setsOf(owner, session.id))[2]).toEqual([]);
  });

it.each([
    ["calories", 250],
    ["caloriesBurned", 250],
    ["heartRate", 150],
    ["avgHeartRate", 142],
    ["route", [[35.68, 139.76], [35.69, 139.77]]],
    ["gps", { lat: 35.68, lng: 139.76 }],
    ["polyline", "_p~iF~ps|U_ulLnnqC"],
  ])("refuses %s on a cardio entry by name, on create and on update (spec 6.2: never recorded)", async (key, value) => {
    const { owner, session, running } = await setup();
    const created = await api.addSet(owner, session.id, running.id, { durationSeconds: 600, distanceM: 1000, [key]: value });
    expectFields(created, [key]);
    expect((await setsOf(owner, session.id))[0]).toEqual([]);

    const set = await addSetTo(owner, session.id, running.id, { durationSeconds: 600 });
    const updated = await api.patchSet(owner, session.id, running.id, set.id, { version: set.version, durationSeconds: 900, [key]: value });
    expectFields(updated, [key]);

    const [row] = await db.select().from(workoutSets).where(eq(workoutSets.id, set.id));
    expect(row).toMatchObject({ durationSeconds: 600, distanceM: null, version: set.version });
    const sets = await setsOf(owner, session.id);
    expect(sets[0]).toEqual([set]);
    // No response carries the key: not the stored set, not the session read back.
    for (const body of [set, (await api.get(owner, session.id)).json]) {
      expect(JSON.stringify(body)).not.toContain(`"${key}"`);
    }
  });

  it("refuses a warm-up cardio entry, on create and on update (always a working set)", async () => {
    const { owner, session, running } = await setup();
    expectFields(await api.addSet(owner, session.id, running.id, { kind: "warmup", durationSeconds: 300 }), ["kind"]);
    const set = await addSetTo(owner, session.id, running.id, { durationSeconds: 300 });
    expectFields(await api.patchSet(owner, session.id, running.id, set.id, { version: set.version, kind: "warmup" }), ["kind"]);
    const ok = await api.patchSet(owner, session.id, running.id, set.id, { version: set.version, kind: "working" });
    expect(ok.status, ok.text).toBe(200);
  });

  it.each([
    ["durationSeconds", 0],
    ["durationSeconds", -60],
    ["durationSeconds", 90.5],
    ["durationSeconds", 86_401],
    ["durationSeconds", "600"],
    ["distanceM", 0],
    ["distanceM", -10],
    ["distanceM", 5005],
    ["distanceM", 12.5],
    ["distanceM", 1_000_010],
  ])("refuses %s = %s (422 on the field)", async (field, value) => {
    const { owner, session, running } = await setup();
    const base = field === "distanceM" ? { durationSeconds: 600 } : {};
    const response = await api.addSet(owner, session.id, running.id, { ...base, [field]: value });
    expectFields(response, [field]);
  });

  it("accepts the bounds: 1 second, 24 hours, 10 m (0.01 km) and 1000 km", async () => {
    const { owner, session, running } = await setup();
    await addSetTo(owner, session.id, running.id, { durationSeconds: 1, distanceM: 10 });
    await addSetTo(owner, session.id, running.id, { durationSeconds: 86_400, distanceM: 1_000_000 });
    expect((await setsOf(owner, session.id))[0]!.map((s) => [s.durationSeconds, s.distanceM])).toEqual([
      [1, 10],
      [86_400, 1_000_000],
    ]);
  });

  it("updates partially: an omitted key keeps its value, null clears the distance", async () => {
    const { owner, session, running } = await setup();
    const set = await addSetTo(owner, session.id, running.id, { durationSeconds: 900, distanceM: 2500 });
    const first = await api.patchSet(owner, session.id, running.id, set.id, { version: set.version, durationSeconds: 960 });
    expect(first.json).toMatchObject({ durationSeconds: 960, distanceM: 2500, version: set.version + 1 });
    const second = await api.patchSet(owner, session.id, running.id, set.id, { version: set.version + 1, distanceM: null });
    expect(second.json).toMatchObject({ durationSeconds: 960, distanceM: null, version: set.version + 2 });
  });
});

describe("sessions mix strength and cardio (spec 6.4, 6.6)", () => {
  it("keeps both formats in one session in display order and completes on a cardio entry alone", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const bench = await addEntry(owner, session.id, BENCH);
    const running = await addEntry(owner, session.id, RUNNING);
    await addSetTo(owner, session.id, bench.id, { kind: "warmup", weightKg: 40, reps: 10 });
    await addSetTo(owner, session.id, running.id, { durationSeconds: 1200 });
    const read = (await api.get(owner, session.id)).json as unknown as WorkoutSession;
    expect(read.exercises.map((e) => e.recordMode)).toEqual(["weighted", "cardio"]);

    const done = await api.patch(owner, session.id, { version: session.version, status: "completed" });
    expect(done.status, done.text).toBe(200);
  });

  it("does not complete when the only cardio entry has a distance but no duration (no_recorded_sets)", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const running = await addEntry(owner, session.id, RUNNING);
    await addSetTo(owner, session.id, running.id, { distanceM: 3000 });
    const refused = await api.patch(owner, session.id, { version: session.version, status: "completed" });
    expect(refused.status).toBe(422);
    expect(errorOf(refused).code).toBe("no_recorded_sets");
  });
});

describe("targets from the previous result (spec 6.5)", () => {
  it("copies the duration and distance of the last completed session's recorded cardio entries", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-03-01T09:00:00Z", [{ exerciseId: RUNNING, sets: [{ durationSeconds: 1500, distanceM: 4000 }] }]);
    await completed(owner, "2026-03-05T09:00:00Z", [
      { exerciseId: RUNNING, sets: [{ durationSeconds: 1800, distanceM: 5000 }, { distanceM: 800 }, { durationSeconds: 300 }] },
      { exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] },
    ]);
    const template = await createTemplate(owner, "走る日", [RUNNING, BENCH, WALKING]);
    const started = await api.start(owner, { templateId: template.id });
    const session = started.json as unknown as WorkoutSession;
    const response = await call(routes.targets, `${PATH}/${session.id}/targets`, { owner, params: { id: session.id } });
    const items = (response.json as unknown as SessionTargets).items;
    expect(items[0]!.sets).toEqual([
      { weightKg: null, reps: null, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: 1800, distanceM: 5000 },
      { weightKg: null, reps: null, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: 300, distanceM: null },
    ]);
    expect(items[1]!.sets).toEqual([{ weightKg: 60, reps: 8, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: null, distanceM: null }]);
    // No previous walking: the target is empty.
    expect(items[2]).toMatchObject({ source: null, sets: [] });
  });
});

describe("cardio progress per day (spec 6.7)", () => {
  /** 2026-11-28T15:30Z = 2026-11-29 00:30 in Tokyo. */
  const NOW = new Date("2026-11-28T15:30:00Z");

  async function progressOf(owner: string, exerciseId: string): Promise<ExerciseProgress> {
    const response = await call(progressApi.progress, `/api/v1/exercises/${exerciseId}/progress?range=30d`, { owner, params: { id: exerciseId } });
    expect(response.status, response.text).toBe(200);
    return response.json as unknown as ExerciseProgress;
  }

  it("sums time and distance, and averages pace over the entries that have a distance, one point per local day", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "Asia/Tokyo" });
    // 11-20 (Tokyo): two sessions folded into one point.
    const a = await completed(owner, "2026-11-20T00:00:00Z", [
      { exerciseId: RUNNING, sets: [{ durationSeconds: 1800, distanceM: 5000 }, { durationSeconds: 600 }, { distanceM: 9990 }] },
    ]);
    const b = await completed(owner, "2026-11-20T10:00:00Z", [
      { exerciseId: RUNNING, sets: [{ durationSeconds: 1200, distanceM: 3000 }] },
      { exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] },
    ]);
    // 11-21: time only.
    await completed(owner, "2026-11-21T00:00:00Z", [{ exerciseId: RUNNING, sets: [{ durationSeconds: 900 }] }]);
    // Walking is a different exercise: not in Running's points.
    await completed(owner, "2026-11-22T00:00:00Z", [{ exerciseId: WALKING, sets: [{ durationSeconds: 3600, distanceM: 4000 }] }]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);

    const progress = await progressOf(owner, RUNNING);
    expect(progress.recordMode).toBe("cardio");
    expect(progress.points).toEqual([
      // (1800 + 1200) s over (5000 + 3000) m = 375 s/km; the 600 s entry has no distance and stays out of the pace.
      { date: "2026-11-20", sessionIds: [a.id, b.id], totalDurationSeconds: 3600, totalDistanceM: 8000, averagePaceSecondsPerKm: 375 },
      { date: "2026-11-21", sessionIds: [expect.any(String)], totalDurationSeconds: 900, totalDistanceM: null, averagePaceSecondsPerKm: null },
    ]);
  });

  it("rounds the pace to whole seconds per km", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-11-20T00:00:00Z", [{ exerciseId: CYCLING, sets: [{ durationSeconds: 1000, distanceM: 3330 }] }]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    // 1000 / 3.33 = 300.3 s/km.
    expect((await progressOf(owner, CYCLING)).points).toMatchObject([{ averagePaceSecondsPerKm: 300 }]);
  });

  it("lists cardio entries in history with total time and distance", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-11-20T00:00:00Z", [
      { exerciseId: RUNNING, sets: [{ durationSeconds: 1800, distanceM: 5000 }, { durationSeconds: 600 }, { distanceM: 700 }] },
      { exerciseId: WALKING, sets: [{ durationSeconds: 1200 }] },
      { exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] },
    ]);
    const response = await call(progressApi.history, "/api/v1/workout-history", { owner });
    const [item] = (response.json as unknown as WorkoutHistoryPage).items;
    expect(item!.exercises).toEqual([
      { exerciseId: RUNNING, name: "Running", recordMode: "cardio", workingSets: 2, totalVolumeKg: null, totalReps: null, totalDurationSeconds: 2400, totalDistanceM: 5000 },
      { exerciseId: WALKING, name: "Walking", recordMode: "cardio", workingSets: 1, totalVolumeKg: null, totalReps: null, totalDurationSeconds: 1200, totalDistanceM: null },
      { exerciseId: BENCH, name: "Barbell Bench Press", recordMode: "weighted", workingSets: 1, totalVolumeKg: 480, totalReps: null, totalDurationSeconds: null, totalDistanceM: null },
    ]);
  });
});

describe("contribution map: a cardio entry counts one set per started 10 minutes (spec 11.2)", () => {
  const NOW = new Date("2026-11-28T15:30:00Z");

  it.each([
    [1, 1],
    [599, 1],
    [600, 1],
    [601, 2],
    [1800, 3],
    [3001, 6],
  ])("%s seconds count %s", async (seconds, sets) => {
    const owner = await createOwner();
    await completed(owner, "2026-11-20T00:00:00Z", [{ exerciseId: RUNNING, sets: [{ durationSeconds: seconds, distanceM: 1000 }] }]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const map = (await call(contributionApi.GET, "/api/v1/contributions", { owner })).json as unknown as Contributions;
    expect(map.workouts).toEqual([{ date: "2026-11-20", count: sets, level: sets <= 4 ? 1 : 2, cardio: { strengthSets: 0, cardioSeconds: seconds } }]);
  });

  it("adds cardio counts to strength sets, per entry, and skips entries without a duration", async () => {
    const owner = await createOwner();
    await completed(owner, "2026-11-20T00:00:00Z", [
      // 25 min → 3, 61 min → 7, distance only → 0
      { exerciseId: RUNNING, sets: [{ durationSeconds: 1500 }, { durationSeconds: 3660, distanceM: 10_000 }, { distanceM: 500 }] },
      { exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }, { weightKg: 60, reps: 8 }] },
    ]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const map = (await call(contributionApi.GET, "/api/v1/contributions", { owner })).json as unknown as Contributions;
    // The day names its parts (WK-5): 2 strength sets and 5160 s of cardio (the distance-only entry has no time).
    expect(map.workouts).toEqual([{ date: "2026-11-20", count: 12, level: 3, cardio: { strengthSets: 2, cardioSeconds: 5160 } }]);
  });

  it("a day without cardio keeps its plain shape; warm-ups and other owners' cardio do not count", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await completed(owner, "2026-11-20T00:00:00Z", [{ exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }, { kind: "warmup", weightKg: 20, reps: 10 }] }]);
    await completed(other, "2026-11-20T00:00:00Z", [{ exerciseId: RUNNING, sets: [{ durationSeconds: 1800 }] }]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const map = (await call(contributionApi.GET, "/api/v1/contributions", { owner })).json as unknown as Contributions;
    expect(map.workouts).toEqual([{ date: "2026-11-20", count: 1, level: 1 }]);
  });
});

describe("export (spec 12.2)", () => {
  it("includes cardio entries with their duration and distance, under export schema version 4", async () => {
    const owner = await createOwner();
    const session = await completed(owner, "2026-11-20T00:00:00Z", [{ exerciseId: RUNNING, sets: [{ durationSeconds: 1800, distanceM: 5000 }] }]);
    const response = await call(exportApi.GET, "/api/v1/account/export", { method: "GET", owner });
    expect(response.status, response.text).toBe(200);
    const data = JSON.parse(response.text) as {
      schemaVersion: number;
      workoutSessions: { id: string; exercises: { recordModeSnapshot: string; nameSnapshot: string; sets: Record<string, unknown>[] }[] }[];
    };
    // The title is the name private/docs/spec-coverage.md cites; the version itself (5 since ONB-3) is pinned in tests/integration/export/export.test.ts.
    expect(data.schemaVersion).toBe(EXPORT_SCHEMA_VERSION);
    const exported = data.workoutSessions.find((s) => s.id === session.id)!;
    expect(exported.exercises).toMatchObject([
      { recordModeSnapshot: "cardio", nameSnapshot: "Running", sets: [{ kind: "working", durationSeconds: 1800, distanceM: 5000, weightKg: null, reps: null }] },
    ]);
  });
});

describe("constraints back the API (spec 6.2)", () => {
  async function cardioEntry() {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, RUNNING);
    return { owner, entry };
  }

  it.each([
    ["a zero duration", { durationSeconds: 0 }, "workout_set_duration_positive"],
    ["a zero distance", { durationSeconds: 60, distanceM: 0 }, "workout_set_distance_positive"],
    ["a distance finer than 10 m", { durationSeconds: 60, distanceM: 1005 }, "workout_set_distance_precision"],
    ["cardio values with reps", { durationSeconds: 60, reps: 5 }, "workout_set_cardio_or_strength"],
    ["cardio values with a weight", { distanceM: 1000, weightKg: 10 }, "workout_set_cardio_or_strength"],
    ["a warm-up with cardio values", { kind: "warmup" as const, durationSeconds: 60 }, "workout_set_cardio_working"],
  ])("refuses %s in the database", async (_, values, constraint) => {
    const { owner, entry } = await cardioEntry();
    const insert = db.insert(workoutSets).values({ ownerId: owner, sessionExerciseId: entry.id, position: 0, ...values });
    await expect(insert).rejects.toMatchObject({ cause: expect.objectContaining({ constraint_name: constraint }) });
  });

  it("refuses a two-sided cardio exercise and snapshot in the database", async () => {
    const owner = await createOwner();
    await expect(createCustomExercise(owner, { recordMode: "cardio", sideMultiplier: 2 })).rejects.toMatchObject({
      cause: expect.objectContaining({ constraint_name: "exercise_cardio_one_side" }),
    });
    const session = await startEmpty(owner);
    const insert = db.insert(workoutSessionExercises).values({
      ownerId: owner,
      sessionId: session.id,
      position: 0,
      nameSnapshot: "x",
      recordModeSnapshot: "cardio",
      sideMultiplierSnapshot: 2,
    });
    await expect(insert).rejects.toMatchObject({ cause: expect.objectContaining({ constraint_name: "workout_session_exercise_cardio_one_side" }) });
  });
});

describe("hasResult in SQL agrees with the shared definition for cardio (spec 6.6)", () => {
  it("counts a cardio entry exactly when it has a duration, in both SQL copies", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const entries: Record<RecordMode, string> = {
      weighted: (await addEntry(owner, session.id, BENCH)).id,
      bodyweight: (await addEntry(owner, session.id, PULL_UP)).id,
      cardio: (await addEntry(owner, session.id, RUNNING)).id,
    };
    const cases: { recordMode: RecordMode; weightKg: number | null; reps: number | null; durationSeconds: number | null; distanceM: number | null }[] = [
      { recordMode: "cardio", weightKg: null, reps: null, durationSeconds: 600, distanceM: null },
      { recordMode: "cardio", weightKg: null, reps: null, durationSeconds: 600, distanceM: 1000 },
      { recordMode: "cardio", weightKg: null, reps: null, durationSeconds: null, distanceM: 1000 },
      { recordMode: "cardio", weightKg: null, reps: null, durationSeconds: null, distanceM: null },
      { recordMode: "weighted", weightKg: 60, reps: 8, durationSeconds: null, distanceM: null },
      { recordMode: "weighted", weightKg: null, reps: 8, durationSeconds: null, distanceM: null },
      { recordMode: "bodyweight", weightKg: null, reps: 8, durationSeconds: null, distanceM: null },
      { recordMode: "bodyweight", weightKg: null, reps: null, durationSeconds: null, distanceM: null },
    ];
    const inserted = await db
      .insert(workoutSets)
      .values(
        cases.map(({ recordMode, ...values }, position) => ({ ownerId: owner, sessionExerciseId: entries[recordMode], position, ...values })),
      )
      .returning({ id: workoutSets.id });
    const viaTargets = await db.execute<{ id: string; ok: boolean }>(sql`
      SELECT ws.id, ${hasResultSql(sql`ws`, sql`se`)} AS ok
      FROM workout_sets ws JOIN workout_session_exercises se ON se.id = ws.session_exercise_id
      WHERE ws.owner_id = ${owner}
    `);
    const viaContributions = await db
      .select({ id: workoutSets.id, ok: sql<boolean>`${setHasResultSql}` })
      .from(workoutSets)
      .innerJoin(workoutSessionExercises, eq(workoutSessionExercises.id, workoutSets.sessionExerciseId))
      .where(eq(workoutSets.ownerId, owner));
    const expected = cases.map((item) => hasResult(item, item.recordMode));
    expect(expected).toEqual([true, true, false, false, true, false, true, false]);
    const a = new Map([...viaTargets].map((row) => [row.id, row.ok]));
    const b = new Map(viaContributions.map((row) => [row.id, row.ok]));
    expect(inserted.map((row) => a.get(row.id))).toEqual(expected);
    expect(inserted.map((row) => b.get(row.id))).toEqual(expected);
  });
});
