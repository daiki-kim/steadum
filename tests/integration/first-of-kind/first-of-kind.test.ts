import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { bodyRecordRoutes } from "@/server/body";
import { closeAllDbClients } from "@/server/db/client";
import { bodyRecords, foodEntries, profiles, workoutSessionExercises, workoutSessions, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { createFoodEntry, hasFoodEntries, mealRoutes } from "@/server/meals";
import { menuRoutes } from "@/server/menus";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";
import { addEntry, addSetTo, api, db, PATH, routes as sessionRoutes, startEmpty } from "../workouts/support";

/**
 * MOTION-3: whether a save is the first record of its kind (spec 6.6, 7.4, 8.1), computed in the create's own
 * transaction and carried in its answer as `firstOfKind`. Each definition's filter conditions (owner, status,
 * working set, create path) get a case that only that condition rejects.
 */

const BENCH = catalogId("exercise", "barbell-bench-press");
const RICE = catalogId("food", "rice-cooked");
const EGG = catalogId("food", "egg");

const meals = mealRoutes(testAuth);
const menus = menuRoutes(testAuth);
const body = bodyRecordRoutes(testAuth);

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

/** 2026-06-10T20:00Z: still 06-10 in UTC. */
const NOW = new Date("2026-06-10T20:00:00Z");

const key = () => crypto.randomUUID();

async function ownerInUtc(): Promise<string> {
  const owner = await createOwner();
  await db.insert(profiles).values({ ownerId: owner, timezone: "UTC" });
  return owner;
}

// ---------------------------------------------------------------------------
// Sessions

function complete(owner: string, id: string, version: number, idempotencyKey = key()) {
  return call(sessionRoutes.update, `${PATH}/${id}`, { method: "PATCH", owner, key: idempotencyKey, body: { version, status: "completed" }, params: { id } });
}

/** An active session of `owner` with one recorded working set (60 kg × 8). */
async function readySession(owner: string) {
  const session = await startEmpty(owner);
  const entry = await addEntry(owner, session.id, BENCH);
  await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 8 });
  return session;
}

/** A session written as another device leaves it, with one set of `kind`; `reps: null` is a set with no result. */
async function storedSession(owner: string, status: "active" | "completed", kind: "working" | "warmup", reps: number | null = 8) {
  const [session] = await db
    .insert(workoutSessions)
    .values({ ownerId: owner, name: "stored", status, startedAt: new Date("2026-06-01T03:00:00Z"), endedAt: status === "completed" ? new Date("2026-06-01T04:00:00Z") : null })
    .returning();
  const [entry] = await db
    .insert(workoutSessionExercises)
    .values({ ownerId: owner, sessionId: session!.id, exerciseId: BENCH, position: 0, nameSnapshot: "bench", recordModeSnapshot: "weighted", sideMultiplierSnapshot: 1 })
    .returning();
  await db.insert(workoutSets).values({ ownerId: owner, sessionExerciseId: entry!.id, position: 0, kind, weightKg: 60, reps });
  return session!;
}

describe("completing a session: firstOfKind (spec 6.6)", () => {
  it("is true for the owner's first completed session with a working set, false for the second", async () => {
    const owner = await createOwner();
    const first = await readySession(owner);
    const done = await complete(owner, first.id, 1);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ id: first.id, status: "completed", firstOfKind: true });

    const second = await readySession(owner);
    expect((await complete(owner, second.id, 1)).json).toMatchObject({ status: "completed", firstOfKind: false });
  });

  it("is false when status=completed is sent again to a completed session (no transition)", async () => {
    const owner = await createOwner();
    const session = await readySession(owner);
    const done = await complete(owner, session.id, 1);
    expect(done.json?.firstOfKind).toBe(true);
    const again = await complete(owner, session.id, done.json!.version as number);
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ status: "completed", firstOfKind: false });
  });

  it("is false on every other edit of a session (a name, a correction of a completed one)", async () => {
    const owner = await createOwner();
    const session = await readySession(owner);
    const renamed = await api.patch(owner, session.id, { version: 1, name: "Push" });
    expect(renamed.json).toMatchObject({ status: "active", firstOfKind: false });
  });

  it("an idempotent replay returns the stored answer, firstOfKind included, even once another session is completed", async () => {
    const owner = await createOwner();
    const session = await readySession(owner);
    const sent = key();
    expect((await complete(owner, session.id, 1, sent)).json?.firstOfKind).toBe(true);
    const other = await readySession(owner);
    expect((await complete(owner, other.id, 1)).json?.firstOfKind).toBe(false);
    const replay = await complete(owner, session.id, 1, sent);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(replay.json?.firstOfKind).toBe(true);
  });

  it("counts only the owner's own completed sessions (another owner's does not count)", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await storedSession(other, "completed", "working");
    const session = await readySession(owner);
    expect((await complete(owner, session.id, 1)).json?.firstOfKind).toBe(true);
  });

  // The status condition (completed) cannot be isolated: workout_one_active_per_owner leaves the session being
  // completed as the owner's only non-completed one, and it is excluded by id.

  it("counts only working sets with a result (a completed session left with a warm-up, or a set without reps, does not count)", async () => {
    const owner = await createOwner();
    await storedSession(owner, "completed", "warmup");
    await storedSession(owner, "completed", "working", null);
    const session = await readySession(owner);
    expect((await complete(owner, session.id, 1)).json?.firstOfKind).toBe(true);

    const counted = await createOwner();
    await storedSession(counted, "completed", "working");
    const later = await readySession(counted);
    expect((await complete(counted, later.id, 1)).json?.firstOfKind).toBe(false);
  });

  it("discarding an untouched empty session never sets it: the DELETE answers 204 with no body, and the next completion is still the first", async () => {
    const owner = await createOwner();
    const empty = await startEmpty(owner);
    const discarded = await api.remove(owner, empty.id, { version: 1 });
    expect(discarded.status).toBe(204);
    expect(discarded.json).toBeUndefined();
    const session = await readySession(owner);
    expect((await complete(owner, session.id, 1)).json?.firstOfKind).toBe(true);
  });

  it("a refused completion (no recorded set) carries no firstOfKind", async () => {
    const owner = await createOwner();
    const empty = await startEmpty(owner);
    const refused = await complete(owner, empty.id, 1);
    expect(refused.status).toBe(422);
    expect(refused.json).not.toHaveProperty("firstOfKind");
  });
});

// ---------------------------------------------------------------------------
// Meals

function logFood(owner: string, values: Record<string, unknown> = {}, idempotencyKey = key()) {
  return call(meals.create, "/api/v1/food-entries", {
    method: "POST",
    owner,
    key: idempotencyKey,
    body: { foodId: RICE, localDate: "2026-06-01", meal: "lunch", quantity: 150, ...values },
  });
}

async function menuOf(owner: string): Promise<string> {
  const created = await call(menus.create, "/api/v1/custom-menus", {
    method: "POST",
    owner,
    key: key(),
    body: { name: "朝定食", items: [{ foodId: RICE, quantity: 150 }, { foodId: EGG, quantity: 50 }] },
  });
  expect(created.status).toBe(201);
  return created.json!.id as string;
}

function expand(owner: string, id: string, idempotencyKey = key()) {
  return call(menus.expand, `/api/v1/custom-menus/${id}/food-entries`, {
    method: "POST",
    owner,
    key: idempotencyKey,
    body: { localDate: "2026-06-01", meal: "breakfast" },
    params: { id },
  });
}

describe("logging food: firstOfKind (spec 7.4), on every create path", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("POST /food-entries: true for the owner's first entry, false for the second (any day, any meal)", async () => {
    const owner = await createOwner();
    const first = await logFood(owner);
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ foodId: RICE, firstOfKind: true });
    expect((await logFood(owner, { localDate: "2026-05-01", meal: "dinner" })).json?.firstOfKind).toBe(false);
  });

  it("POST /custom-menus/[id]/food-entries: true once for the whole first expansion, false for the next", async () => {
    const owner = await createOwner();
    const menu = await menuOf(owner);
    const first = await expand(owner, menu);
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ meal: "breakfast", firstOfKind: true });
    expect(first.json!.entries).toHaveLength(2);
    expect((await expand(owner, menu)).json?.firstOfKind).toBe(false);
  });

  it("the two paths see each other's entries: an add after an expansion, and an expansion after an add, are not first", async () => {
    const expandedFirst = await createOwner();
    expect((await expand(expandedFirst, await menuOf(expandedFirst))).json?.firstOfKind).toBe(true);
    expect((await logFood(expandedFirst)).json?.firstOfKind).toBe(false);

    const addedFirst = await createOwner();
    expect((await logFood(addedFirst)).json?.firstOfKind).toBe(true);
    expect((await expand(addedFirst, await menuOf(addedFirst))).json?.firstOfKind).toBe(false);
  });

  it("counts only the owner's own entries", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    expect((await logFood(other)).status).toBe(201);
    expect((await logFood(owner)).json?.firstOfKind).toBe(true);
  });

  it("an idempotent replay returns the stored answer with firstOfKind true, on both paths", async () => {
    const owner = await createOwner();
    const sent = key();
    expect((await logFood(owner, {}, sent)).json?.firstOfKind).toBe(true);
    expect((await logFood(owner)).json?.firstOfKind).toBe(false);
    const replay = await logFood(owner, {}, sent);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(replay.json?.firstOfKind).toBe(true);

    const viaMenu = await createOwner();
    const menu = await menuOf(viaMenu);
    const expandKey = key();
    expect((await expand(viaMenu, menu, expandKey)).json?.firstOfKind).toBe(true);
    const replayed = await expand(viaMenu, menu, expandKey);
    expect(replayed.headers.get("Idempotent-Replayed")).toBe("true");
    expect(replayed.json?.firstOfKind).toBe(true);
  });

  it("a refused add (a future day) writes nothing, and the next add is still the first", async () => {
    const owner = await ownerInUtc();
    expect((await logFood(owner, { localDate: "2026-06-11" })).status).toBe(422);
    expect((await logFood(owner)).json?.firstOfKind).toBe(true);
  });

  it("the weaker rule: two creates whose transactions overlap can both be first (no per-owner lock)", async () => {
    const owner = await createOwner();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let firstSeen!: (first: boolean) => void;
    const seenInFirst = new Promise<boolean>((resolve) => (firstSeen = resolve));
    const tx1 = db.transaction(async (tx) => {
      const first = !(await hasFoodEntries(tx, owner));
      await createFoodEntry(tx, owner, { foodId: RICE, localDate: "2026-06-01", meal: "lunch", quantity: 100 });
      firstSeen(first);
      await held;
    });
    const firstOfTx1 = await Promise.race([seenInFirst, tx1.then(() => false)]);
    const firstOfTx2 = await db.transaction(async (tx) => {
      const first = !(await hasFoodEntries(tx, owner));
      await createFoodEntry(tx, owner, { foodId: RICE, localDate: "2026-06-01", meal: "dinner", quantity: 100 });
      return first;
    });
    release();
    await tx1;
    expect([firstOfTx1, firstOfTx2]).toEqual([true, true]);
    const rows = await db.select().from(foodEntries).where(sql`${foodEntries.ownerId} = ${owner}`);
    expect(rows).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Body records

function put(owner: string, date: string, values: Record<string, unknown>, idempotencyKey = key()) {
  return call(body.item.PUT, `/api/v1/body-records/${date}`, { method: "PUT", owner, key: idempotencyKey, body: values, params: { date } });
}

describe("recording body composition: firstOfKind (spec 8.1)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is true for the owner's first record and false for a record of another day", async () => {
    const owner = await ownerInUtc();
    const first = await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null });
    expect(first.status).toBe(201);
    expect(first.json).toEqual({ date: "2026-06-10", weightKg: 70, bodyFatPercent: null, version: 1, firstOfKind: true });
    const second = await put(owner, "2026-06-09", { weightKg: 71, bodyFatPercent: null, version: null });
    expect(second.status).toBe(201);
    expect(second.json?.firstOfKind).toBe(false);
  });

  it("is false when the only record is overwritten (an update, 200)", async () => {
    const owner = await ownerInUtc();
    await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null });
    const updated = await put(owner, "2026-06-10", { weightKg: 69.5, bodyFatPercent: null, version: 1 });
    expect(updated.status).toBe(200);
    expect(updated.json).toEqual({ date: "2026-06-10", weightKg: 69.5, bodyFatPercent: null, version: 2, firstOfKind: false });
  });

  it("counts only the owner's own records", async () => {
    const owner = await ownerInUtc();
    const other = await createOwner();
    await db.insert(bodyRecords).values({ ownerId: other, localDate: "2026-06-10", weightKg: 60 });
    expect((await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null })).json?.firstOfKind).toBe(true);
  });

  it("an idempotent replay returns the stored answer with firstOfKind true", async () => {
    const owner = await ownerInUtc();
    const sent = key();
    expect((await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null }, sent)).json?.firstOfKind).toBe(true);
    await put(owner, "2026-06-09", { weightKg: 71, bodyFatPercent: null, version: null });
    const replay = await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null }, sent);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(replay.json?.firstOfKind).toBe(true);
  });
});
