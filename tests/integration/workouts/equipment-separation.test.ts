import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { profiles } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { workoutProgressRoutes, type SessionTargets, type WorkoutSession } from "@/server/workouts";
import type { ExerciseProgress, WorkoutHistoryPage } from "@/shared/workouts/progress";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";
import { addEntry, addSetTo, api, createTemplate, db, PATH, routes as sessionRoutes, startEmpty } from "./support";

/**
 * Spec 6.1: exercises with different equipment are different exercises, each
 * with its own history and graph. Barbell, Smith machine and dumbbell bench
 * press recorded on the same days, through the real session API, never mix:
 * progress, the history list and the targets of the next session are per
 * exercise id (GAP-2).
 */

const progressRoutes = workoutProgressRoutes(testAuth);
const BARBELL = catalogId("exercise", "barbell-bench-press");
const SMITH = catalogId("exercise", "smith-machine-bench-press");
const DUMBBELL = catalogId("exercise", "dumbbell-bench-press");

const NOW = new Date("2026-11-28T15:30:00Z");

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

type SetValues = { kind?: "warmup" | "working"; weightKg: number; reps: number };

/** A completed session started at `startedAt` (an hour long), one entry per item in order. */
async function completed(owner: string, startedAt: string, entries: { exerciseId: string; sets: SetValues[] }[]): Promise<WorkoutSession> {
  const session = await startEmpty(owner);
  for (const entry of entries) {
    const added = await addEntry(owner, session.id, entry.exerciseId);
    for (const set of entry.sets) await addSetTo(owner, session.id, added.id, { kind: "working", ...set });
  }
  const response = await api.patch(owner, session.id, {
    version: session.version,
    status: "completed",
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + 3_600_000).toISOString(),
  });
  expect(response.status, response.text).toBe(200);
  return response.json as unknown as WorkoutSession;
}

async function progress(owner: string, exerciseId: string): Promise<ExerciseProgress> {
  const res = await call(progressRoutes.progress, `/api/v1/exercises/${exerciseId}/progress?range=all`, { owner, params: { id: exerciseId } });
  expect(res.status, res.text).toBe(200);
  return res.json as unknown as ExerciseProgress;
}

async function history(owner: string): Promise<WorkoutHistoryPage> {
  const res = await call(progressRoutes.history, "/api/v1/workout-history", { owner });
  expect(res.status, res.text).toBe(200);
  return res.json as unknown as WorkoutHistoryPage;
}

const pointsOf = (body: ExerciseProgress) => body.points.map((p) => ("totalVolumeKg" in p ? { date: p.date, sessionIds: p.sessionIds, volume: p.totalVolumeKg, max: p.maxWeightKg } : p));

/**
 * Day 1 (11-10 Tokyo): barbell and dumbbell bench in one session.
 * Day 2 (11-12): Smith machine bench alone.
 * Day 3 (11-14): barbell bench alone.
 */
async function recordBenches(owner: string) {
  const both = await completed(owner, "2026-11-10T03:00:00.000Z", [
    { exerciseId: BARBELL, sets: [{ weightKg: 100, reps: 5 }, { kind: "warmup", weightKg: 40, reps: 10 }] },
    { exerciseId: DUMBBELL, sets: [{ weightKg: 30, reps: 10 }, { weightKg: 32, reps: 8 }] },
  ]);
  const smith = await completed(owner, "2026-11-12T03:00:00.000Z", [{ exerciseId: SMITH, sets: [{ weightKg: 80, reps: 8 }] }]);
  const barbell = await completed(owner, "2026-11-14T03:00:00.000Z", [{ exerciseId: BARBELL, sets: [{ weightKg: 105, reps: 3 }] }]);
  return { both, smith, barbell };
}

describe("exercises with different equipment keep their own records (spec 6.1)", () => {
  it("progress is per exercise id: barbell, Smith machine and dumbbell bench press each have only their own points", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "Asia/Tokyo" });
    const { both, smith, barbell } = await recordBenches(owner);

    expect(pointsOf(await progress(owner, BARBELL))).toEqual([
      { date: "2026-11-10", sessionIds: [both.id], volume: 500, max: 100 },
      { date: "2026-11-14", sessionIds: [barbell.id], volume: 315, max: 105 },
    ]);
    // Per side (× 2): (30 × 10 + 32 × 8) × 2; the barbell's 100 kg of the same session is not its max.
    expect(pointsOf(await progress(owner, DUMBBELL))).toEqual([{ date: "2026-11-10", sessionIds: [both.id], volume: 1112, max: 32 }]);
    expect(pointsOf(await progress(owner, SMITH))).toEqual([{ date: "2026-11-12", sessionIds: [smith.id], volume: 640, max: 80 }]);
    expect((await progress(owner, DUMBBELL)).exercise).toMatchObject({ id: DUMBBELL, name: "Dumbbell Bench Press" });
  });

  it("the history list keeps each exercise of a session apart, with its own id and totals", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "Asia/Tokyo" });
    const { both, smith, barbell } = await recordBenches(owner);

    const page = await history(owner);
    expect(page.items.map((s) => s.id)).toEqual([barbell.id, smith.id, both.id]);
    const totals = (index: number) => page.items[index]!.exercises.map(({ exerciseId, name, workingSets, totalVolumeKg }) => ({ exerciseId, name, workingSets, totalVolumeKg }));
    expect(totals(2)).toEqual([
      { exerciseId: BARBELL, name: "Barbell Bench Press", workingSets: 1, totalVolumeKg: 500 },
      { exerciseId: DUMBBELL, name: "Dumbbell Bench Press", workingSets: 2, totalVolumeKg: 1112 },
    ]);
    expect(totals(1)).toEqual([{ exerciseId: SMITH, name: "Smith Machine Bench Press", workingSets: 1, totalVolumeKg: 640 }]);
    expect(totals(0)).toEqual([{ exerciseId: BARBELL, name: "Barbell Bench Press", workingSets: 1, totalVolumeKg: 315 }]);
  });

  it("the targets of the next session come from the same exercise id: the dumbbell's last result, not the more recent barbell or Smith one", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "Asia/Tokyo" });
    const { both, barbell } = await recordBenches(owner);

    const template = await createTemplate(owner, "胸", [DUMBBELL, SMITH, BARBELL]);
    const started = await api.start(owner, { templateId: template.id });
    expect(started.status).toBe(201);
    const session = started.json as unknown as WorkoutSession;
    const res = await call(sessionRoutes.targets, `${PATH}/${session.id}/targets`, { owner, params: { id: session.id } });
    expect(res.status).toBe(200);
    const body = res.json as unknown as SessionTargets;
    const byExercise = Object.fromEntries(body.items.map((item) => [item.exerciseId, { source: item.source?.sessionId ?? null, sets: item.sets.map((s) => [s.weightKg, s.reps]) }]));
    expect(byExercise[DUMBBELL]).toEqual({ source: both.id, sets: [[30, 10], [32, 8]] });
    expect(byExercise[BARBELL]).toEqual({ source: barbell.id, sets: [[105, 3]] });
    expect(byExercise[SMITH]?.sets).toEqual([[80, 8]]);
  });
});
