import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { contributionRoutes } from "@/server/aggregates/contributions";
import { closeAllDbClients } from "@/server/db/client";
import { profiles, workoutSessionExercises, workoutSessions, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { mealRoutes } from "@/server/meals";
import type { Contributions } from "@/shared/contributions";
import type { RecordMode } from "@/shared/exercises";
import { addDays, last53Weeks, localDayRange } from "@/shared/time";
import { hasResult, type SetKind } from "@/shared/workouts";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";
import { addEntry, addSetTo, api as sessions, startEmpty } from "../workouts/support";

const db = getTestDb();
const routes = contributionRoutes(testAuth);
const meals = mealRoutes(testAuth);
const PATH = "/api/v1/contributions";
const BENCH = catalogId("exercise", "barbell-bench-press");
const RICE = catalogId("food", "rice-cooked");

/**
 * 2026-11-28T15:30Z: Saturday 11-28 in UTC, already Sunday 11-29 00:30 in
 * Tokyo. The Tokyo window is 2025-11-30 (Sun) … 2026-11-29; a UTC one would
 * be 2025-11-23 … 2026-11-28.
 */
const NOW = new Date("2026-11-28T15:30:00Z");
const TODAY = "2026-11-29";
const FROM = "2025-11-30";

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

const key = () => crypto.randomUUID();

async function contributions(owner: string): Promise<Contributions> {
  const res = await call(routes.GET, PATH, { owner });
  expect(res.status).toBe(200);
  return res.json as unknown as Contributions;
}

const countsOf = (days: Contributions["workouts"]) => Object.fromEntries(days.map((d) => [d.date, d.count]));

async function ownerIn(timezone: string | null): Promise<string> {
  const owner = await createOwner();
  if (timezone) await db.insert(profiles).values({ ownerId: owner, timezone });
  return owner;
}

type SetSpec = { mode?: RecordMode; kind?: SetKind; weightKg?: number | null; reps?: number | null };

/** Inserts a session of `owner` started at `startedAt`, one entry per record mode used, with `sets` in order. */
async function insertSession(owner: string, startedAt: Date, sets: SetSpec[], status: "active" | "completed" = "completed") {
  const [session] = await db
    .insert(workoutSessions)
    .values({ ownerId: owner, name: "", status, startedAt, endedAt: status === "completed" ? startedAt : null })
    .returning();
  const entries = new Map<RecordMode, string>();
  for (const [index, spec] of sets.entries()) {
    const mode = spec.mode ?? "weighted";
    if (!entries.has(mode)) {
      const [entry] = await db
        .insert(workoutSessionExercises)
        .values({
          ownerId: owner,
          sessionId: session!.id,
          position: entries.size,
          nameSnapshot: mode,
          recordModeSnapshot: mode,
          sideMultiplierSnapshot: 1,
        })
        .returning();
      entries.set(mode, entry!.id);
    }
    await db.insert(workoutSets).values({
      ownerId: owner,
      sessionExerciseId: entries.get(mode)!,
      position: index,
      kind: spec.kind ?? "working",
      weightKg: spec.weightKg === undefined ? (mode === "weighted" ? 60 : null) : spec.weightKg,
      reps: spec.reps === undefined ? 8 : spec.reps,
    });
  }
  return session!;
}

/** `n` working sets with a result. */
const recorded = (n: number): SetSpec[] => Array.from({ length: n }, () => ({}));

/** Noon (Tokyo) of `date`. */
const noonTokyo = (date: string) => new Date(`${date}T03:00:00Z`);

describe("GET /api/v1/contributions — window and time zone (spec 11.1)", () => {
  it("anchors the 53 weeks on today in the owner's zone, weeks starting on Sunday", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const body = await contributions(owner);
    expect(body).toEqual({ today: TODAY, from: FROM, workouts: [], meals: [] });
    expect(last53Weeks(TODAY)[0]![0]).toBe(FROM);
  });

  it("uses Asia/Tokyo when the owner has no profile", async () => {
    const owner = await ownerIn(null);
    expect((await contributions(owner)).today).toBe(TODAY);
  });

  it("anonymous requests are 401", async () => {
    expect((await call(routes.GET, PATH)).status).toBe(401);
  });

  it("dates a session by the local date of its start: 23:30 and 00:30 Tokyo fall on different days (not UTC)", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    // 2026-11-20 23:30 Tokyo = 14:30Z the same UTC day; 2026-11-21 00:30 Tokyo = 15:30Z on 11-20 UTC.
    await insertSession(owner, new Date("2026-11-20T14:30:00Z"), recorded(2));
    await insertSession(owner, new Date("2026-11-20T15:30:00Z"), recorded(3));
    expect(countsOf((await contributions(owner)).workouts)).toEqual({ "2026-11-20": 2, "2026-11-21": 3 });

    // Changing the zone re-evaluates the same records (both are 11-20 in UTC).
    await db.update(profiles).set({ timezone: "UTC" }).where(eq(profiles.ownerId, owner));
    const utc = await contributions(owner);
    expect(utc.today).toBe("2026-11-28");
    expect(countsOf(utc.workouts)).toEqual({ "2026-11-20": 5 });
  });

  it("counts sessions at the DST transitions of America/New_York on the right local day", async () => {
    const owner = await ownerIn("America/New_York");
    // Spring forward 2026-03-08 (23-hour day), fall back 2026-11-01 (25-hour day).
    await insertSession(owner, new Date("2026-03-08T04:59:59Z"), recorded(1)); // 03-07 23:59:59 EST
    await insertSession(owner, new Date("2026-03-08T05:30:00Z"), recorded(2)); // 03-08 00:30 EST
    await insertSession(owner, new Date("2026-03-09T03:30:00Z"), recorded(3)); // 03-08 23:30 EDT
    await insertSession(owner, new Date("2026-03-09T04:00:00Z"), recorded(4)); // 03-09 00:00 EDT
    await insertSession(owner, new Date("2026-11-01T03:30:00Z"), recorded(1)); // 10-31 23:30 EDT
    await insertSession(owner, new Date("2026-11-01T05:30:00Z"), recorded(2)); // 11-01 01:30 EDT
    await insertSession(owner, new Date("2026-11-01T06:30:00Z"), recorded(3)); // 11-01 01:30 EST (again)
    await insertSession(owner, new Date("2026-11-02T04:30:00Z"), recorded(4)); // 11-01 23:30 EST
    await insertSession(owner, new Date("2026-11-02T05:00:00Z"), recorded(5)); // 11-02 00:00 EST
    const body = await contributions(owner);
    expect(body.today).toBe("2026-11-28"); // 10:30 EST
    expect(countsOf(body.workouts)).toEqual({
      "2026-03-07": 1,
      "2026-03-08": 5,
      "2026-03-09": 4,
      "2026-10-31": 1,
      "2026-11-01": 9,
      "2026-11-02": 5,
    });
  });

  it("counts the first and the last day of the window and nothing outside it", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const first = localDayRange(FROM, "Asia/Tokyo");
    const last = localDayRange(TODAY, "Asia/Tokyo");
    await insertSession(owner, first.start, recorded(1));
    await insertSession(owner, new Date(first.start.getTime() - 1), recorded(7)); // 2025-11-29 23:59:59.999
    await insertSession(owner, new Date(last.start.getTime() + 60_000), recorded(2)); // today 00:01
    expect(countsOf((await contributions(owner)).workouts)).toEqual({ [FROM]: 1, [TODAY]: 2 });

    const meal = await call(meals.create, "/api/v1/food-entries", {
      method: "POST",
      owner,
      key: key(),
      body: { foodId: RICE, localDate: addDays(FROM, -1), meal: "lunch", quantity: 100 },
    });
    expect(meal.status).toBe(201);
    expect((await contributions(owner)).meals).toEqual([]);
  });
});

describe("workouts (spec 11.2)", () => {
  // One session per combination, each on its own day, so each day's count is
  // exactly whether the SQL counted that one set. The expectation comes from
  // `hasResult` itself: the SQL must agree with the definition the session
  // API's completion check uses (B-012).
  const combos: (Required<SetSpec> & { name: string })[] = [];
  for (const mode of ["weighted", "bodyweight"] as const) {
    for (const kind of ["working", "warmup"] as const) {
      for (const weightKg of [null, 0, 60]) {
        for (const reps of [null, 0, 8]) {
          if (mode === "bodyweight" && weightKg !== null) continue; // a bodyweight set has no weight (B-012)
          combos.push({ mode, kind, weightKg, reps, name: `${mode} ${kind} weight=${weightKg} reps=${reps}` });
        }
      }
    }
  }

  it("counts exactly the working sets that `hasResult` says have a result", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const expected: Record<string, number> = {};
    for (const [index, combo] of combos.entries()) {
      const date = addDays("2026-10-01", index);
      await insertSession(owner, noonTokyo(date), [combo]);
      const counted = combo.kind === "working" && hasResult({ weightKg: combo.weightKg, reps: combo.reps, durationSeconds: null }, combo.mode);
      if (counted) expected[date] = 1;
    }
    // Sanity: the table covers both outcomes.
    expect(Object.keys(expected).length).toBeGreaterThan(0);
    expect(Object.keys(expected).length).toBeLessThan(combos.length);
    expect(countsOf((await contributions(owner)).workouts)).toEqual(expected);
  });

  it("adds up sets of every completed session of the day and skips the session in progress", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-02"), [...recorded(3), { mode: "bodyweight", weightKg: null, reps: 10 }]);
    await insertSession(owner, new Date("2026-11-02T10:00:00Z"), recorded(2));
    await insertSession(owner, new Date("2026-11-02T11:00:00Z"), recorded(9), "active");
    expect(countsOf((await contributions(owner)).workouts)).toEqual({ "2026-11-02": 6 });
  });

  it("another owner's completed sets on the same day are not counted", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const stranger = await ownerIn("Asia/Tokyo");
    await insertSession(owner, noonTokyo("2026-11-03"), recorded(1));
    await insertSession(stranger, noonTokyo("2026-11-03"), recorded(10));
    expect(countsOf((await contributions(owner)).workouts)).toEqual({ "2026-11-03": 1 });
  });

  it("reports the level of each day at the spec boundaries", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const days: [string, number, number][] = [
      ["2026-11-01", 4, 1],
      ["2026-11-02", 5, 2],
      ["2026-11-03", 8, 2],
      ["2026-11-04", 9, 3],
      ["2026-11-05", 12, 3],
      ["2026-11-06", 13, 4],
      ["2026-11-07", 1, 1],
    ];
    for (const [date, sets] of days) await insertSession(owner, noonTokyo(date), recorded(sets));
    expect((await contributions(owner)).workouts).toEqual(days.map(([date, count, level]) => ({ date, count, level })));
  });

  it("recounts after a set is corrected or deleted, a session is moved to another day, and after a session is deleted", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, BENCH);
    const sets = [];
    for (let i = 0; i < 5; i++) sets.push(await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 8 }));
    // The session starts at the database's now(), so it is pinned to a fixed day while completing it.
    let res = await sessions.patch(owner, session.id, {
      version: 1,
      status: "completed",
      startedAt: "2026-11-09T03:00:00Z",
      endedAt: "2026-11-09T04:00:00Z",
    });
    expect(res.status).toBe(200);
    expect((await contributions(owner)).workouts).toEqual([{ date: "2026-11-09", count: 5, level: 2 }]);

    // Correcting a set so it has no result.
    res = await sessions.patchSet(owner, session.id, entry.id, sets[0]!.id, { version: 1, reps: null });
    expect(res.status).toBe(200);
    expect((await contributions(owner)).workouts).toEqual([{ date: "2026-11-09", count: 4, level: 1 }]);

    // Correcting a set into a warm-up.
    res = await sessions.patchSet(owner, session.id, entry.id, sets[1]!.id, { version: 1, kind: "warmup" });
    expect(res.status).toBe(200);
    expect(countsOf((await contributions(owner)).workouts)).toEqual({ "2026-11-09": 3 });

    // Deleting a set.
    res = await sessions.removeSet(owner, session.id, entry.id, sets[2]!.id, { version: 1 });
    expect(res.status).toBe(204);
    expect(countsOf((await contributions(owner)).workouts)).toEqual({ "2026-11-09": 2 });

    // Correcting the start time moves the session to that day.
    res = await sessions.patch(owner, session.id, { version: 2, startedAt: "2026-11-10T03:00:00Z", endedAt: "2026-11-10T04:00:00Z" });
    expect(res.status).toBe(200);
    expect(countsOf((await contributions(owner)).workouts)).toEqual({ "2026-11-10": 2 });

    // Deleting the session removes the day.
    res = await sessions.remove(owner, session.id, { version: 3 });
    expect(res.status).toBe(204);
    expect((await contributions(owner)).workouts).toEqual([]);
  });
});

describe("meals (spec 11.3)", () => {
  async function log(owner: string, localDate: string, meal: string) {
    const res = await call(meals.create, "/api/v1/food-entries", {
      method: "POST",
      owner,
      key: key(),
      body: { foodId: RICE, localDate, meal, quantity: 100 },
    });
    expect(res.status).toBe(201);
    return res.json as unknown as { id: string; version: number };
  }

  it("counts the meal slots with at least one entry, once per slot", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await log(owner, "2026-11-01", "breakfast");
    await log(owner, "2026-11-01", "breakfast");
    await log(owner, "2026-11-01", "breakfast");
    for (const meal of ["breakfast", "lunch"]) await log(owner, "2026-11-02", meal);
    for (const meal of ["breakfast", "lunch", "dinner"]) await log(owner, "2026-11-03", meal);
    for (const meal of ["breakfast", "lunch", "dinner", "snack", "snack"]) await log(owner, TODAY, meal);
    expect((await contributions(owner)).meals).toEqual([
      { date: "2026-11-01", count: 1, level: 1 },
      { date: "2026-11-02", count: 2, level: 2 },
      { date: "2026-11-03", count: 3, level: 3 },
      { date: TODAY, count: 4, level: 4 },
    ]);
  });

  it("another owner's entries on the same day are not counted", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const stranger = await ownerIn("Asia/Tokyo");
    await log(owner, "2026-11-05", "lunch");
    for (const meal of ["breakfast", "dinner", "snack"]) await log(stranger, "2026-11-05", meal);
    expect(countsOf((await contributions(owner)).meals)).toEqual({ "2026-11-05": 1 });
  });

  it("recounts after an entry is moved to another slot or day, and after it is deleted", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await log(owner, "2026-11-06", "breakfast");
    const lunch = await log(owner, "2026-11-06", "lunch");
    expect(countsOf((await contributions(owner)).meals)).toEqual({ "2026-11-06": 2 });

    const patch = (body: unknown) =>
      call(meals.update, `/api/v1/food-entries/${lunch.id}`, { method: "PATCH", owner, key: key(), params: { id: lunch.id }, body });
    expect((await patch({ version: 1, meal: "breakfast" })).status).toBe(200);
    expect(countsOf((await contributions(owner)).meals)).toEqual({ "2026-11-06": 1 });

    expect((await patch({ version: 2, localDate: "2026-11-07" })).status).toBe(200);
    expect(countsOf((await contributions(owner)).meals)).toEqual({ "2026-11-06": 1, "2026-11-07": 1 });

    const removed = await call(meals.remove, `/api/v1/food-entries/${lunch.id}`, {
      method: "DELETE",
      owner,
      key: key(),
      params: { id: lunch.id },
      body: { version: 3 },
    });
    expect(removed.status).toBe(204);
    expect(countsOf((await contributions(owner)).meals)).toEqual({ "2026-11-06": 1 });
  });
});
