import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { profiles, workoutSessionExercises, workoutSessions, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { workoutProgressRoutes } from "@/server/workouts";
import type { RecordMode } from "@/shared/exercises";
import { addDays, localDayRange } from "@/shared/time";
import type { SetKind } from "@/shared/workouts";
import type { ExerciseProgress, WorkoutHistoryPage } from "@/shared/workouts/progress";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";
import { addEntry, addSetTo, createCustomExercise, db, api as sessions, startEmpty } from "./support";

const routes = workoutProgressRoutes(testAuth);
const BENCH = catalogId("exercise", "barbell-bench-press");
const SQUAT = catalogId("exercise", "barbell-back-squat");
const PULL_UP = catalogId("exercise", "pull-up");

/**
 * 2026-11-28T15:30Z: Saturday 11-28 in UTC, already Sunday 11-29 00:30 in
 * Tokyo, so "today" and the window start differ from UTC's.
 */
const NOW = new Date("2026-11-28T15:30:00Z");
const TODAY = "2026-11-29";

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

async function ownerIn(timezone: string | null): Promise<string> {
  const owner = await createOwner();
  if (timezone) await db.insert(profiles).values({ ownerId: owner, timezone });
  return owner;
}

type SetSpec = {
  kind?: SetKind;
  weightKg?: number | null;
  reps?: number | null;
  addedWeightKg?: number | null;
  assistanceWeightKg?: number | null;
};
type EntrySpec = { exerciseId: string | null; mode?: RecordMode; side?: 1 | 2; name?: string; sets: SetSpec[] };

/** Inserts a session of `owner` started at `startedAt` with the given entries, in order. */
async function insertSession(
  owner: string,
  startedAt: Date,
  entries: EntrySpec[],
  options: { status?: "active" | "completed"; name?: string; minutes?: number; durationSeconds?: number } = {},
) {
  const status = options.status ?? "completed";
  const [session] = await db
    .insert(workoutSessions)
    .values({
      ownerId: owner,
      name: options.name ?? "",
      status,
      startedAt,
      endedAt: status === "completed" ? new Date(startedAt.getTime() + (options.minutes ?? 60) * 60_000) : null,
      durationSeconds: options.durationSeconds ?? null,
    })
    .returning();
  for (const [position, entry] of entries.entries()) {
    const mode = entry.mode ?? "weighted";
    const [row] = await db
      .insert(workoutSessionExercises)
      .values({
        ownerId: owner,
        sessionId: session!.id,
        exerciseId: entry.exerciseId,
        position,
        nameSnapshot: entry.name ?? "種目",
        recordModeSnapshot: mode,
        sideMultiplierSnapshot: entry.side ?? 1,
      })
      .returning();
    for (const [index, set] of entry.sets.entries()) {
      await db.insert(workoutSets).values({
        ownerId: owner,
        sessionExerciseId: row!.id,
        position: index,
        kind: set.kind ?? "working",
        weightKg: set.weightKg === undefined ? (mode === "weighted" ? 60 : null) : set.weightKg,
        reps: set.reps === undefined ? 8 : set.reps,
        addedWeightKg: set.addedWeightKg ?? null,
        assistanceWeightKg: set.assistanceWeightKg ?? null,
      });
    }
  }
  return session!;
}

/** Gives the session `sessionId` of `owner` one recorded working set, so it counts as history. */
async function addRecordedSet(owner: string, sessionId: string) {
  const [row] = await db
    .insert(workoutSessionExercises)
    .values({ ownerId: owner, sessionId, exerciseId: SQUAT, position: 0, nameSnapshot: "種目", recordModeSnapshot: "weighted", sideMultiplierSnapshot: 1 })
    .returning();
  await db.insert(workoutSets).values({ ownerId: owner, sessionExerciseId: row!.id, position: 0, kind: "working", weightKg: 60, reps: 8 });
}

/** Noon (Tokyo) of `date`. */
const noonTokyo = (date: string) => new Date(`${date}T03:00:00Z`);

async function progress(owner: string, exerciseId: string, query = ""): Promise<ExerciseProgress> {
  const res = await call(routes.progress, `/api/v1/exercises/${exerciseId}/progress${query}`, { owner, params: { id: exerciseId } });
  expect(res.status, res.text).toBe(200);
  return res.json as unknown as ExerciseProgress;
}

const valuesOf = (body: ExerciseProgress) =>
  Object.fromEntries(
    body.points.map((p) => [
      p.date,
      "totalVolumeKg" in p ? [p.totalVolumeKg, p.maxWeightKg] : "totalReps" in p ? [p.totalReps, p.maxAddedWeightKg] : [p.totalDurationSeconds, p.totalDistanceM],
    ]),
  );

describe("GET /api/v1/exercises/[id]/progress — weighted (spec 6.7)", () => {
  it("sums weight × reps × side multiplier of the working sets with a result, and takes their heaviest weight", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-10"), [
      {
        exerciseId: BENCH,
        sets: [
          { kind: "warmup", weightKg: 200, reps: 5 }, // warm-up: neither volume nor max
          { weightKg: 60, reps: 8 }, // 480
          { weightKg: 62.5, reps: 6 }, // 375
          { weightKg: 150, reps: null }, // no result: neither volume nor max
          { weightKg: null, reps: 10 }, // no result
          { weightKg: 0, reps: 10 }, // a result of 0 kg
        ],
      },
      // The same exercise again in the same session, entered per side.
      { exerciseId: BENCH, side: 2, sets: [{ weightKg: 20.125, reps: 10 }] }, // 402.5
      // Another exercise of the session does not count.
      { exerciseId: SQUAT, sets: [{ weightKg: 300, reps: 10 }] },
    ]);
    const body = await progress(owner, BENCH);
    expect(body).toMatchObject({ recordMode: "weighted", today: TODAY, range: "90d", from: addDays(TODAY, -89) });
    expect(body.exercise).toMatchObject({ id: BENCH, name: "Barbell Bench Press", archived: false });
    expect(body.points).toEqual([{ date: "2026-11-10", sessionIds: [expect.any(String)], totalVolumeKg: 1257.5, maxWeightKg: 62.5 }]);
  });

  it("folds every completed session of a local day into one point, sessions in start order", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const late = await insertSession(owner, new Date("2026-11-11T12:00:00Z"), [{ exerciseId: BENCH, sets: [{ weightKg: 80, reps: 5 }] }]); // 21:00
    const early = await insertSession(owner, new Date("2026-11-10T22:00:00Z"), [{ exerciseId: BENCH, sets: [{ weightKg: 70, reps: 10 }] }]); // 07:00
    const body = await progress(owner, BENCH);
    expect(body.points).toEqual([{ date: "2026-11-11", sessionIds: [early.id, late.id], totalVolumeKg: 1100, maxWeightKg: 80 }]);
  });

  it("dates a session by the local start date: 23:30 and 00:30 Tokyo are two days, and a time zone change re-dates them", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, new Date("2026-11-20T14:30:00Z"), [{ exerciseId: BENCH, sets: [{ weightKg: 60, reps: 1 }] }]);
    await insertSession(owner, new Date("2026-11-20T15:30:00Z"), [{ exerciseId: BENCH, sets: [{ weightKg: 70, reps: 1 }] }]);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-20": [60, 60], "2026-11-21": [70, 70] });

    await db.update(profiles).set({ timezone: "UTC" }).where(eq(profiles.ownerId, owner));
    const utc = await progress(owner, BENCH);
    expect(utc.today).toBe("2026-11-28");
    expect(valuesOf(utc)).toEqual({ "2026-11-20": [130, 70] });
  });

  it("puts sessions around the DST changes of America/New_York on the right local day", async () => {
    const owner = await ownerIn("America/New_York");
    const at = (iso: string, weightKg: number) => insertSession(owner, new Date(iso), [{ exerciseId: BENCH, sets: [{ weightKg, reps: 1 }] }]);
    await at("2026-11-01T03:30:00Z", 1); // 10-31 23:30 EDT
    await at("2026-11-01T05:30:00Z", 2); // 11-01 01:30 EDT
    await at("2026-11-01T06:30:00Z", 3); // 11-01 01:30 EST (again)
    await at("2026-11-02T04:30:00Z", 4); // 11-01 23:30 EST
    await at("2026-11-02T05:00:00Z", 5); // 11-02 00:00 EST
    expect(valuesOf(await progress(owner, BENCH))).toEqual({
      "2026-10-31": [1, 1],
      "2026-11-01": [9, 4],
      "2026-11-02": [5, 5],
    });
  });

  it("counts completed sessions only: a session in progress on its own day adds no point", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-12"), [{ exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] }]);
    await insertSession(owner, noonTokyo("2026-11-13"), [{ exerciseId: BENCH, sets: [{ weightKg: 100, reps: 8 }] }], { status: "active" });
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-12": [480, 60] });
  });

  it("counts working sets only: a heavier warm-up on the same day changes neither value", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-12"), [
      { exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }, { kind: "warmup", weightKg: 100, reps: 8 }] },
    ]);
    // A day of warm-ups only has no point.
    await insertSession(owner, noonTokyo("2026-11-13"), [{ exerciseId: BENCH, sets: [{ kind: "warmup", weightKg: 40, reps: 8 }] }]);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-12": [480, 60] });
  });

  it("counts the owner's sessions only: another user's completed sets of the same common exercise on the same day are not added", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const stranger = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-14"), [{ exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] }]);
    await insertSession(stranger, noonTokyo("2026-11-14"), [{ exerciseId: BENCH, sets: [{ weightKg: 100, reps: 10 }] }]);
    await insertSession(stranger, noonTokyo("2026-11-15"), [{ exerciseId: BENCH, sets: [{ weightKg: 100, reps: 10 }] }]);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-14": [480, 60] });
  });

  it("only counts entries whose record mode snapshot is the exercise's", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-16"), [{ exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] }]);
    // An entry with the other record mode, alone on its day, would add a point of its own.
    await insertSession(owner, noonTokyo("2026-11-17"), [{ exerciseId: BENCH, mode: "bodyweight", sets: [{ reps: 30 }] }]);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-16": [480, 60] });
  });
});

describe("bodyweight (spec 6.7)", () => {
  it("sums the reps of working sets with reps and takes the largest added weight", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-10"), [
      {
        exerciseId: PULL_UP,
        mode: "bodyweight",
        sets: [
          { reps: 10 },
          { reps: 6, addedWeightKg: 10 },
          { reps: 4, addedWeightKg: 12.5 },
          { reps: 8, assistanceWeightKg: 20 }, // assisted: reps count, no added weight
          { reps: null, addedWeightKg: 40 }, // no result
          { kind: "warmup", reps: 20, addedWeightKg: 30 },
        ],
      },
    ]);
    // Only assisted and plain sets on another day: no added weight.
    await insertSession(owner, noonTokyo("2026-11-11"), [
      { exerciseId: PULL_UP, mode: "bodyweight", sets: [{ reps: 5 }, { reps: 0 }, { reps: 5, assistanceWeightKg: 10 }] },
    ]);
    const body = await progress(owner, PULL_UP);
    expect(body.recordMode).toBe("bodyweight");
    expect(body.points).toEqual([
      { date: "2026-11-10", sessionIds: [expect.any(String)], totalReps: 28, maxAddedWeightKg: 12.5 },
      { date: "2026-11-11", sessionIds: [expect.any(String)], totalReps: 10, maxAddedWeightKg: null },
    ]);
  });
});

describe("range (spec 6.7 期間の切り替え)", () => {
  it.each([
    ["30d", 30],
    ["90d", 90],
    ["1y", 365],
  ] as const)("%s covers today and the %i days up to it in the owner's zone, nothing before", async (range, days) => {
    const owner = await ownerIn("Asia/Tokyo");
    const first = addDays(TODAY, -(days - 1));
    const firstStart = localDayRange(first, "Asia/Tokyo").start;
    const todayStart = localDayRange(TODAY, "Asia/Tokyo").start;
    await insertSession(owner, firstStart, [{ exerciseId: BENCH, sets: [{ weightKg: 1, reps: 1 }] }]);
    await insertSession(owner, new Date(firstStart.getTime() - 1), [{ exerciseId: BENCH, sets: [{ weightKg: 2, reps: 1 }] }]);
    await insertSession(owner, new Date(todayStart.getTime() + 60_000), [{ exerciseId: BENCH, sets: [{ weightKg: 3, reps: 1 }] }]);
    const body = await progress(owner, BENCH, `?range=${range}`);
    expect(body).toMatchObject({ range, today: TODAY, from: first });
    expect(valuesOf(body)).toEqual({ [first]: [1, 1], [TODAY]: [3, 3] });
  });

  it("all covers every day up to today, from the first record", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2019-01-05"), [{ exerciseId: BENCH, sets: [{ weightKg: 40, reps: 1 }] }]);
    await insertSession(owner, noonTokyo("2026-11-01"), [{ exerciseId: BENCH, sets: [{ weightKg: 50, reps: 1 }] }]);
    const body = await progress(owner, BENCH, "?range=all");
    expect(body).toMatchObject({ range: "all", from: null });
    expect(valuesOf(body)).toEqual({ "2019-01-05": [40, 40], "2026-11-01": [50, 50] });
  });

  it("rejects an unknown range with 422", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const res = await call(routes.progress, `/api/v1/exercises/${BENCH}/progress?range=7d`, { owner, params: { id: BENCH } });
    expect(res.status).toBe(422);
    expect(res.json?.error.fields).toHaveProperty("range");
  });
});

describe("which exercises (spec 4.2)", () => {
  it("serves the owner's own exercise, and the same 404 for another user's, an unknown and a malformed id", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const stranger = await ownerIn("Asia/Tokyo");
    const mine = await createCustomExercise(owner, { name: "自作プレス" });
    const theirs = await createCustomExercise(stranger, { name: "他人の種目" });
    await insertSession(owner, noonTokyo("2026-11-20"), [{ exerciseId: mine.id, sets: [{ weightKg: 10, reps: 10 }] }]);
    expect(valuesOf(await progress(owner, mine.id))).toEqual({ "2026-11-20": [100, 10] });

    const bodies = [];
    for (const id of [theirs.id, crypto.randomUUID(), "not-a-uuid"]) {
      const res = await call(routes.progress, `/api/v1/exercises/${id}/progress`, { owner, params: { id } });
      expect(res.status).toBe(404);
      bodies.push(res.text);
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it("anonymous requests are 401", async () => {
    expect((await call(routes.progress, `/api/v1/exercises/${BENCH}/progress`, { params: { id: BENCH } })).status).toBe(401);
    expect((await call(routes.history, "/api/v1/workout-history")).status).toBe(401);
  });
});

describe("recalculation after corrections and deletions (spec 6.6, 17.1)", () => {
  it("follows set corrections, set deletion, moving the session to another day and deleting the session", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, BENCH);
    const a = await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 8 });
    const b = await addSetTo(owner, session.id, entry.id, { weightKg: 80, reps: 5 });
    const c = await addSetTo(owner, session.id, entry.id, { weightKg: 70, reps: 6 });
    let res = await sessions.patch(owner, session.id, {
      version: 1,
      status: "completed",
      startedAt: "2026-11-09T03:00:00Z",
      endedAt: "2026-11-09T04:00:00Z",
    });
    expect(res.status).toBe(200);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-09": [1300, 80] });

    // Correcting a value.
    res = await sessions.patchSet(owner, session.id, entry.id, a.id, { version: 1, weightKg: 65 });
    expect(res.status).toBe(200);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-09": [1340, 80] });

    // The heaviest set becomes a warm-up.
    res = await sessions.patchSet(owner, session.id, entry.id, b.id, { version: 1, kind: "warmup" });
    expect(res.status).toBe(200);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-09": [940, 70] });

    // Deleting a set.
    res = await sessions.removeSet(owner, session.id, entry.id, c.id, { version: 1 });
    expect(res.status).toBe(204);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-09": [520, 65] });

    // Moving the session to another day moves the point.
    res = await sessions.patch(owner, session.id, { version: 2, startedAt: "2026-11-10T03:00:00Z", endedAt: "2026-11-10T04:00:00Z" });
    expect(res.status).toBe(200);
    expect(valuesOf(await progress(owner, BENCH))).toEqual({ "2026-11-10": [520, 65] });

    // Removing the result of the last working set removes the point.
    res = await sessions.patchSet(owner, session.id, entry.id, a.id, { version: 2, reps: null });
    expect(res.status).toBe(200);
    expect((await progress(owner, BENCH)).points).toEqual([]);
    res = await sessions.patchSet(owner, session.id, entry.id, a.id, { version: 3, reps: 8 });
    expect(res.status).toBe(200);

    // Deleting the session removes it from the graph and the history.
    expect((await history(owner)).items.map((s) => s.id)).toEqual([session.id]);
    res = await sessions.remove(owner, session.id, { version: 3 });
    expect(res.status).toBe(204);
    expect((await progress(owner, BENCH)).points).toEqual([]);
    expect((await history(owner)).items).toEqual([]);
  });
});

async function history(owner: string, query = ""): Promise<WorkoutHistoryPage> {
  const res = await call(routes.history, `/api/v1/workout-history${query}`, { owner });
  expect(res.status, res.text).toBe(200);
  return res.json as unknown as WorkoutHistoryPage;
}

describe("GET /api/v1/workout-history (spec 6.6)", () => {
  it("lists the owner's completed sessions, newest first, with the local date, duration and per-exercise totals", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const stranger = await ownerIn("Asia/Tokyo");
    const older = await insertSession(
      owner,
      new Date("2026-11-20T14:30:00Z"), // 23:30 Tokyo
      [
        {
          exerciseId: BENCH,
          name: "ベンチ",
          side: 2,
          sets: [{ weightKg: 20, reps: 10 }, { kind: "warmup", weightKg: 10, reps: 10 }, { weightKg: 20, reps: null }],
        },
        { exerciseId: PULL_UP, mode: "bodyweight", name: "Pull-Up", sets: [{ reps: 8 }, { reps: 6, addedWeightKg: 5 }] },
        { exerciseId: null, name: "消えた種目", sets: [] },
      ],
      // The entered duration (45 min) is the one shown, not end − start (75 min, WK-6).
      { name: "胸の日", minutes: 75, durationSeconds: 45 * 60 },
    );
    const newer = await insertSession(owner, new Date("2026-11-20T15:30:00Z"), [{ exerciseId: SQUAT, sets: [{ weightKg: 100, reps: 5 }] }]);
    await insertSession(owner, new Date("2026-11-21T03:00:00Z"), [{ exerciseId: SQUAT, sets: [{}] }], { status: "active" });
    await insertSession(stranger, new Date("2026-11-21T03:00:00Z"), [{ exerciseId: SQUAT, sets: [{}] }]);

    const page = await history(owner);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((s) => s.id)).toEqual([newer.id, older.id]);
    expect(page.items[1]).toEqual({
      id: older.id,
      name: "胸の日",
      date: "2026-11-20",
      startedAt: "2026-11-20T14:30:00.000Z",
      endedAt: "2026-11-20T15:45:00.000Z",
      durationSeconds: 45 * 60,
      exercises: [
        { exerciseId: BENCH, name: "ベンチ", recordMode: "weighted", workingSets: 1, totalVolumeKg: 400, totalReps: null, totalDurationSeconds: null, totalDistanceM: null },
        { exerciseId: PULL_UP, name: "Pull-Up", recordMode: "bodyweight", workingSets: 2, totalVolumeKg: null, totalReps: 14, totalDurationSeconds: null, totalDistanceM: null },
        { exerciseId: null, name: "消えた種目", recordMode: "weighted", workingSets: 0, totalVolumeKg: 0, totalReps: null, totalDurationSeconds: null, totalDistanceM: null },
      ],
    });
    expect(page.items[0]!.date).toBe("2026-11-21");
  });

  it("pages with a cursor without skipping or repeating sessions that started within the same millisecond", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const same = new Date("2026-11-01T03:00:00.123Z");
    const suffix = () => crypto.randomUUID().slice(24);
    // Ids are chosen so a cursor cut to milliseconds fails: the session 400 µs later
    // ends the first page and has the smallest id, so (.123, its id) would sort
    // every session at exactly .123 (larger ids) before the cursor and skip them.
    const micro = `00000000-0000-4000-8000-${suffix()}`;
    const ids = [1, 2, 3].map((n) => `ffffffff-000${n}-4000-8000-${suffix()}`);
    for (const id of ids) {
      await db.insert(workoutSessions).values({ id, ownerId: owner, name: "", status: "completed", startedAt: same, endedAt: same });
      await addRecordedSet(owner, id);
    }
    await db.insert(workoutSessions).values({ id: micro, ownerId: owner, name: "", status: "completed", startedAt: same, endedAt: same });
    await addRecordedSet(owner, micro);
    await db.execute(
      sql`UPDATE workout_sessions SET started_at = started_at + interval '400 microseconds', ended_at = ended_at + interval '400 microseconds' WHERE id = ${micro}`,
    );
    const latest = await insertSession(owner, new Date("2026-11-02T03:00:00Z"), [{ exerciseId: SQUAT, sets: [{}] }]);

    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const page: WorkoutHistoryPage = await history(owner, `?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      pages.push(page.items.map((s) => s.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages).toEqual([[latest.id, micro], [ids[2], ids[1]], [ids[0]]]);
  });

  it("leaves out completed sessions without a recorded working set (spec 6.6, QA-4), also when paging", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const day = (n: number) => new Date(`2026-11-${String(n).padStart(2, "0")}T03:00:00Z`);
    // Exactly one recorded working set is enough.
    const one = await insertSession(owner, day(10), [{ exerciseId: SQUAT, sets: [{ weightKg: 60, reps: 5 }, { kind: "warmup" }, { reps: null }] }]);
    const bodyweight = await insertSession(owner, day(9), [{ exerciseId: PULL_UP, mode: "bodyweight", sets: [{ reps: 3 }] }]);
    // Each of these has none: no exercise, an exercise without sets, warm-ups only,
    // working sets without reps or (weighted) without weight, or a deleted exercise's empty entry.
    await insertSession(owner, day(8), []);
    await insertSession(owner, day(7), [{ exerciseId: SQUAT, sets: [] }]);
    await insertSession(owner, day(6), [{ exerciseId: SQUAT, sets: [{ kind: "warmup", weightKg: 100, reps: 5 }] }]);
    await insertSession(owner, day(5), [{ exerciseId: SQUAT, sets: [{ weightKg: 100, reps: null }, { weightKg: null, reps: 5 }] }]);
    await insertSession(owner, day(4), [{ exerciseId: PULL_UP, mode: "bodyweight", sets: [{ reps: null, addedWeightKg: 10 }] }]);
    await insertSession(owner, day(2), [{ exerciseId: null, name: "消えた種目", sets: [] }]);
    const oldest = await insertSession(owner, day(3), [{ exerciseId: SQUAT, sets: [{ weightKg: 0, reps: 1 }] }]);

    expect((await history(owner)).items.map((s) => s.id)).toEqual([one.id, bodyweight.id, oldest.id]);
    // The page size counts listed sessions, so the skipped ones never leave a short page before the end.
    const first = await history(owner, "?limit=2");
    expect(first.items.map((s) => s.id)).toEqual([one.id, bodyweight.id]);
    const second = await history(owner, `?limit=2&cursor=${first.nextCursor}`);
    expect(second.items.map((s) => s.id)).toEqual([oldest.id]);
    expect(second.nextCursor).toBeNull();
  });

  it("rejects a malformed cursor and an out-of-range limit with 422", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    for (const query of ["?cursor=abc", "?cursor=2026-11-01T00:00:00.000Z_x", "?limit=0", "?limit=51", "?limit=1.5"]) {
      const res = await call(routes.history, `/api/v1/workout-history${query}`, { owner });
      expect(res.status, query).toBe(422);
    }
  });
});
