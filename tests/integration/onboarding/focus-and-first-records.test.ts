import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { findOrCreateUser } from "@/server/auth/users";
import { closeAllDbClients } from "@/server/db/client";
import { foodEntries, onboardingStates, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { onboardingRoutes, readOnboarding } from "@/server/onboarding";
import { LOG_FOCUSES } from "@/shared/onboarding";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import {
  createExercise,
  createFood,
  createSession,
  createSessionExercise,
  expectConstraintViolation,
} from "../db/fixtures";
import { call, createOwner, testAuth } from "../http/support";
import { addEntry, addSetTo, api, startEmpty } from "../workouts/support";

const db = getTestDb();
const routes = onboardingRoutes(testAuth);
const BENCH = catalogId("exercise", "barbell-bench-press");
const RUNNING = catalogId("exercise", "running");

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

/** A user as the first sign-up leaves them: the intro pending and every hint, "today" included. */
async function signedUp(): Promise<string> {
  const user = await db.transaction((tx) =>
    findOrCreateUser(tx, { sub: `sub-${randomUUID()}` }),
  );
  return user.id;
}

async function storedFocus(owner: string): Promise<string | null | undefined> {
  const rows = await db.execute<{ focus: string | null; intro: string }>(
    sql`SELECT focus, intro FROM onboarding_states WHERE owner_id = ${owner}`,
  );
  return rows[0]?.focus;
}

async function storedIntro(owner: string): Promise<string | undefined> {
  const [row] = await db
    .select({ intro: onboardingStates.intro })
    .from(onboardingStates)
    .where(eq(onboardingStates.ownerId, owner));
  return row?.intro;
}

/** Ends the intro; a body without a `round` is sent for the round the caller is shown now. */
const endIntro = async (owner: string, body: Record<string, unknown>) =>
  call(routes.intro.POST, "/api/v1/onboarding/intro", {
    method: "POST",
    owner,
    key: randomUUID(),
    body:
      "round" in body
        ? body
        : { ...body, round: (await readOnboarding(db, owner)).round },
  });
const dismiss = (owner: string, area: string) =>
  call(routes.hints.POST, "/api/v1/onboarding/hints", {
    method: "POST",
    owner,
    key: randomUUID(),
    body: { area },
  });
const replay = (owner: string) =>
  call(routes.replay.POST, "/api/v1/onboarding/replay", {
    method: "POST",
    owner,
    key: randomUUID(),
  });

type Values = Record<string, unknown>;

/** A session of `owner` started at `startedAt`, one entry per item, completed through the API. */
async function session(
  owner: string,
  startedAt: string,
  entries: { exerciseId: string; sets: Values[] }[],
) {
  const started = await startEmpty(owner);
  for (const entry of entries) {
    const added = await addEntry(owner, started.id, entry.exerciseId);
    for (const set of entry.sets)
      await addSetTo(owner, started.id, added.id, set);
  }
  const endedAt = new Date(Date.parse(startedAt) + 3_600_000).toISOString();
  const response = await api.patch(owner, started.id, {
    version: started.version,
    status: "completed",
    startedAt,
    endedAt,
  });
  expect(response.status, response.text).toBe(200);
  return started;
}

/** One set written straight to the tables, so a session can be completed without any set the map counts. */
async function storedSet(
  owner: string,
  status: "active" | "completed",
  set: Partial<typeof workoutSets.$inferInsert>,
) {
  const exercise = await createExercise(db, owner);
  const startedAt = new Date("2026-11-20T00:00:00Z");
  const stored = await createSession(
    db,
    owner,
    status === "completed"
      ? { status, startedAt, endedAt: new Date("2026-11-20T01:00:00Z") }
      : { startedAt },
  );
  const entry = await createSessionExercise(db, owner, stored.id, exercise.id);
  await db
    .insert(workoutSets)
    .values({
      ownerId: owner,
      sessionExerciseId: entry.id,
      position: 0,
      kind: "working",
      ...set,
    });
}

async function foodEntry(owner: string, localDate: string) {
  const food = await createFood(db, owner);
  await db.insert(foodEntries).values({
    ownerId: owner,
    foodId: food.id,
    localDate,
    meal: "snack",
    nameSnapshot: food.name,
    unitSnapshot: "g",
    quantity: 100,
    calories: 100,
    proteinG: 10,
    fatG: 5,
    carbG: 3,
  });
}

const firstRecordsOf = async (owner: string) =>
  (await readOnboarding(db, owner)).firstRecords;

describe("the onboarding_states.focus column (ONB-3)", () => {
  it("refuses a focus outside workouts / meals / both on real Postgres", async () => {
    const owner = await signedUp();
    await expectConstraintViolation(
      () =>
        db.execute(
          sql`UPDATE onboarding_states SET focus = 'cardio' WHERE owner_id = ${owner}`,
        ),
      "onboarding_focus_valid",
      "23514",
    );
  });

  it("accepts NULL and each of the three focuses", async () => {
    const owner = await signedUp();
    expect(await storedFocus(owner)).toBeNull();
    for (const focus of [...LOG_FOCUSES, null]) {
      await db.execute(
        sql`UPDATE onboarding_states SET focus = ${focus} WHERE owner_id = ${owner}`,
      );
      expect(await storedFocus(owner)).toBe(focus);
    }
  });
});

describe("POST /api/v1/onboarding/intro with a focus", () => {
  for (const focus of LOG_FOCUSES) {
    it(`stores the focus ${focus} with the outcome and answers it in the view`, async () => {
      const owner = await signedUp();
      const response = await endIntro(owner, { outcome: "completed", focus });
      expect(response.status, response.text).toBe(200);
      expect(response.json).toMatchObject({ introPending: false, focus });
      expect(await storedIntro(owner)).toBe("completed");
      expect(await storedFocus(owner)).toBe(focus);
    });
  }

  it("stores the focus with a skip too", async () => {
    const owner = await signedUp();
    expect(
      (await endIntro(owner, { outcome: "skipped", focus: "meals" })).status,
    ).toBe(200);
    expect(await storedIntro(owner)).toBe("skipped");
    expect(await storedFocus(owner)).toBe("meals");
  });

  it("an ending for another round stores neither the outcome nor the focus", async () => {
    const owner = await signedUp();
    expect(
      (await endIntro(owner, { outcome: "completed", focus: "meals" })).status,
    ).toBe(200);
    const shown = (await readOnboarding(db, owner)).round;
    await replay(owner);

    const response = await endIntro(owner, {
      outcome: "skipped",
      focus: "workouts",
      round: shown,
    });

    expect(response.status, response.text).toBe(200);
    expect(response.json).toMatchObject({ introPending: true, focus: "meals" });
    expect(await storedIntro(owner)).toBe("pending");
    expect(await storedFocus(owner)).toBe("meals");
  });

  it("refuses a focus outside the three with a validation error on the field, and writes nothing", async () => {
    const owner = await signedUp();
    for (const focus of ["cardio", "", "Both", null, 1, ["meals"]]) {
      const response = await endIntro(owner, { outcome: "completed", focus });
      expect(response.status, JSON.stringify(focus)).toBe(422);
      expect(response.json).toMatchObject({
        error: {
          code: "validation_failed",
          fields: { focus: expect.any(String) },
        },
      });
    }
    expect(await storedIntro(owner)).toBe("pending");
    expect(await storedFocus(owner)).toBeNull();
  });

  it("an ending without a focus keeps the stored one (a replay ended by Skip does not erase the earlier answer)", async () => {
    const owner = await signedUp();
    await endIntro(owner, { outcome: "completed", focus: "meals" });
    await replay(owner);

    const response = await endIntro(owner, { outcome: "skipped" });

    expect(response.status, response.text).toBe(200);
    expect(response.json).toMatchObject({
      introPending: false,
      focus: "meals",
    });
    expect(await storedIntro(owner)).toBe("skipped");
    expect(await storedFocus(owner)).toBe("meals");
  });

  it("an ending without a focus and none stored leaves it NULL", async () => {
    const owner = await signedUp();
    expect(
      (await endIntro(owner, { outcome: "completed" })).json,
    ).toMatchObject({ focus: null });
    expect(await storedFocus(owner)).toBeNull();
  });
});

describe("OnboardingView.focus", () => {
  it("is null while the column is NULL", async () => {
    const owner = await signedUp();
    expect((await readOnboarding(db, owner)).focus).toBeNull();
  });

  it("is null for an account without a row", async () => {
    const owner = await createOwner();
    expect(await readOnboarding(db, owner)).toMatchObject({
      focus: null,
      firstRecords: null,
    });
  });

  it("survives a replay, so the replayed intro can preselect it", async () => {
    const owner = await signedUp();
    await endIntro(owner, { outcome: "completed", focus: "workouts" });
    const response = await replay(owner);
    expect(response.json).toMatchObject({
      introPending: true,
      focus: "workouts",
    });
    expect((await readOnboarding(db, owner)).focus).toBe("workouts");
  });
});

describe("OnboardingView.firstRecords", () => {
  it("is null once the today hint is dismissed, and back after a replay", async () => {
    const owner = await signedUp();
    const response = await dismiss(owner, "today");
    expect(response.json).toMatchObject({ firstRecords: null });
    expect(await firstRecordsOf(owner)).toBeNull();
    await replay(owner);
    expect(await firstRecordsOf(owner)).toEqual({
      workouts: false,
      meals: false,
    });
  });

  it("stays while only other hints are dismissed", async () => {
    const owner = await signedUp();
    for (const area of ["workouts", "meals", "progress"])
      await dismiss(owner, area);
    expect(await firstRecordsOf(owner)).toEqual({
      workouts: false,
      meals: false,
    });
  });

  it("counts a working set older than 53 weeks (no date window)", async () => {
    const owner = await signedUp();
    await session(owner, "2024-01-10T00:00:00Z", [
      { exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] },
    ]);
    expect(await firstRecordsOf(owner)).toEqual({
      workouts: true,
      meals: false,
    });
  });

  it("counts a cardio entry as a workout", async () => {
    const owner = await signedUp();
    await session(owner, "2026-11-20T00:00:00Z", [
      { exerciseId: RUNNING, sets: [{ durationSeconds: 1800 }] },
    ]);
    expect(await firstRecordsOf(owner)).toEqual({
      workouts: true,
      meals: false,
    });
  });

  it("counts one food entry as meals, however old", async () => {
    const owner = await signedUp();
    await foodEntry(owner, "2020-01-01");
    expect(await firstRecordsOf(owner)).toEqual({
      workouts: false,
      meals: true,
    });
  });

  it("does not count an empty session that was discarded", async () => {
    const owner = await signedUp();
    const started = await startEmpty(owner);
    const removed = await api.remove(owner, started.id, {
      version: started.version,
    });
    expect(removed.status, removed.text).toBeLessThan(300);
    expect(await firstRecordsOf(owner)).toEqual({
      workouts: false,
      meals: false,
    });
  });

  // Each case fails only on its own condition of the map's definition (spec 11.2).
  it("does not count a set the workout map does not count: in an unfinished session, a warm-up, or one without a result", async () => {
    // The control: the same stored set, completed, working and with a result, counts.
    const counted = await signedUp();
    await storedSet(counted, "completed", { weightKg: 60, reps: 8 });
    expect(await firstRecordsOf(counted)).toEqual({
      workouts: true,
      meals: false,
    });

    const inProgress = await signedUp();
    await storedSet(inProgress, "active", { weightKg: 60, reps: 8 });
    const warmUp = await signedUp();
    await storedSet(warmUp, "completed", {
      kind: "warmup",
      weightKg: 60,
      reps: 8,
    });
    const noResult = await signedUp();
    await storedSet(noResult, "completed", { weightKg: 60 });

    for (const owner of [inProgress, warmUp, noResult])
      expect(await firstRecordsOf(owner)).toEqual({
        workouts: false,
        meals: false,
      });
  });

  it("reads only the caller's records", async () => {
    const owner = await signedUp();
    const other = await signedUp();
    await session(other, "2026-11-20T00:00:00Z", [
      { exerciseId: BENCH, sets: [{ weightKg: 60, reps: 8 }] },
    ]);
    await foodEntry(other, "2026-11-20");
    expect(await firstRecordsOf(owner)).toEqual({
      workouts: false,
      meals: false,
    });
    expect(await firstRecordsOf(other)).toEqual({
      workouts: true,
      meals: true,
    });
  });
});
