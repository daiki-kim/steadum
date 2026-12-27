import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { exercises, users, workoutSessionExercises, workoutSessions } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { catalogExercises } from "@/server/db/seed-data/exercises";
import { exerciseRoutes, updateExercise, type Exercise } from "@/server/exercises";
import { MUSCLE_TAGS } from "@/shared/exercises";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = exerciseRoutes(testAuth);
const PATH = "/api/v1/exercises";

const BENCH_ID = catalogId("exercise", "barbell-bench-press");
const PUSH_UP_ID = catalogId("exercise", "push-up");

const CUSTOM = {
  name: "ケーブルフライ(ロー)",
  category: "chest",
  muscleTags: ["pectoralis-major-clavicular"],
  equipment: "cable",
  recordMode: "weighted",
  sideMultiplier: 2,
} as const;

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

function list(owner: string, query = "") {
  return call(routes.list, `${PATH}${query}`, { owner });
}

function create(owner: string, body: unknown, key = crypto.randomUUID()) {
  return call(routes.create, PATH, { method: "POST", owner, key, body });
}

function get(owner: string, id: string) {
  return call(routes.get, `${PATH}/${id}`, { owner, params: { id } });
}

function patch(owner: string, id: string, body: unknown, key = crypto.randomUUID()) {
  return call(routes.update, `${PATH}/${id}`, { method: "PATCH", owner, key, body, params: { id } });
}

async function createCustom(owner: string, overrides: Record<string, unknown> = {}): Promise<Exercise> {
  const response = await create(owner, { ...CUSTOM, ...overrides });
  expect(response.status).toBe(201);
  return response.json as unknown as Exercise;
}

function items(response: { json?: unknown }): Exercise[] {
  return (response.json as { items: Exercise[] }).items;
}

async function rowOf(id: string) {
  const [row] = await db.select().from(exercises).where(eq(exercises.id, id));
  return row;
}

/** Records `exerciseId` in a session of `owner` (the exercise then has usage history). */
async function recordInSession(owner: string, exerciseId: string, executor: Pick<typeof db, "insert"> = db) {
  const [session] = await executor
    .insert(workoutSessions)
    .values({ ownerId: owner, name: "Push", status: "completed", startedAt: new Date("2026-06-01T10:00:00Z"), endedAt: new Date("2026-06-01T11:00:00Z") })
    .returning();
  await executor.insert(workoutSessionExercises).values({
    ownerId: owner,
    sessionId: session!.id,
    exerciseId,
    position: 0,
    nameSnapshot: CUSTOM.name,
    recordModeSnapshot: "weighted",
    sideMultiplierSnapshot: 2,
  });
  return session!.id;
}

describe("GET /api/v1/exercises", () => {
  it("lists every common exercise plus the owner's own, never another owner's", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const mine = await createCustom(owner);
    const theirs = await createCustom(other, { name: "他人の種目" });

    const response = await list(owner);
    expect(response.status).toBe(200);
    const ids = items(response).map((e) => e.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    expect(items(response).filter((e) => e.common)).toHaveLength(catalogExercises.length);
    expect(items(response).filter((e) => !e.common).map((e) => e.id)).toEqual([mine.id]);
  });

  it("presents a common exercise with its English name only and as read-only catalog data", async () => {
    const owner = await createOwner();
    const bench = items(await list(owner)).find((e) => e.id === BENCH_ID);
    expect(bench).toEqual({
      id: BENCH_ID,
      name: "Barbell Bench Press",
      category: "chest",
      muscleTags: ["pectoralis-major", "triceps-brachii", "anterior-deltoid"],
      equipment: "barbell",
      recordMode: "weighted",
      sideMultiplier: 1,
      common: true,
      archived: false,
      inUse: false,
      version: 1,
    });
  });

  it("orders by category (spec order), then name", async () => {
    const owner = await createOwner();
    const all = items(await list(owner));
    const order = ["chest", "back", "legs", "shoulders", "arms", "core", "cardio", "other"];
    const ranks = all.map((e) => order.indexOf(e.category));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("narrows by category and by equipment, and by both together", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner, { category: "legs", equipment: "dumbbell" });

    const legs = items(await list(owner, "?category=legs"));
    expect(legs.length).toBeGreaterThan(1);
    expect(legs.every((e) => e.category === "legs")).toBe(true);
    expect(legs.map((e) => e.id)).toContain(mine.id);

    const barbell = items(await list(owner, "?equipment=barbell"));
    expect(barbell.length).toBeGreaterThan(1);
    expect(barbell.every((e) => e.equipment === "barbell")).toBe(true);
    expect(barbell.map((e) => e.id)).toContain(BENCH_ID);

    const both = items(await list(owner, "?category=legs&equipment=dumbbell"));
    expect(both.every((e) => e.category === "legs" && e.equipment === "dumbbell")).toBe(true);
    expect(both.map((e) => e.id)).toContain(mine.id);
    expect(both.map((e) => e.id)).not.toContain(BENCH_ID);
  });

  it("rejects an unknown filter value with 422 rather than ignoring it", async () => {
    const owner = await createOwner();
    expect((await list(owner, "?category=neck")).status).toBe(422);
    expect((await list(owner, "?equipment=band")).status).toBe(422);
    expect((await list(owner, "?includeArchived=yes")).status).toBe(422);
  });

  it("leaves archived exercises out unless includeArchived=true", async () => {
    const owner = await createOwner();
    const kept = await createCustom(owner, { name: "残す" });
    const gone = await createCustom(owner, { name: "しまう" });
    expect((await patch(owner, gone.id, { version: gone.version, archived: true })).status).toBe(200);

    const active = items(await list(owner)).map((e) => e.id);
    expect(active).toContain(kept.id);
    expect(active).not.toContain(gone.id);

    const all = items(await list(owner, "?includeArchived=true"));
    expect(all.find((e) => e.id === gone.id)).toMatchObject({ archived: true, name: "しまう" });
    expect(all.map((e) => e.id)).toContain(kept.id);
  });

  it("marks exercises with usage history as inUse", async () => {
    const owner = await createOwner();
    const used = await createCustom(owner, { name: "使った" });
    const unused = await createCustom(owner, { name: "未使用" });
    await recordInSession(owner, used.id);
    await recordInSession(owner, BENCH_ID);

    const all = items(await list(owner));
    expect(all.find((e) => e.id === used.id)?.inUse).toBe(true);
    expect(all.find((e) => e.id === unused.id)?.inUse).toBe(false);
    expect(all.find((e) => e.id === BENCH_ID)?.inUse).toBe(true);

    // Another owner's history with the same common exercise is not this owner's.
    const stranger = await createOwner();
    expect(items(await list(stranger)).find((e) => e.id === BENCH_ID)?.inUse).toBe(false);
  });

  it("is 401 without a session", async () => {
    expect((await call(routes.list, PATH)).status).toBe(401);
  });
});

describe("GET /api/v1/exercises/[id]", () => {
  it("returns a common exercise and the owner's own, archived ones included (past records keep their name)", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    await patch(owner, mine.id, { version: 1, archived: true });

    expect(await get(owner, PUSH_UP_ID)).toMatchObject({ status: 200, json: { id: PUSH_UP_ID, recordMode: "bodyweight", common: true } });
    expect(await get(owner, mine.id)).toMatchObject({ status: 200, json: { id: mine.id, name: CUSTOM.name, archived: true } });
  });

  it("answers another owner's exercise exactly like an unknown or malformed id", async () => {
    const owner = await createOwner();
    const theirs = await createCustom(await createOwner());

    const foreign = await get(owner, theirs.id);
    const unknown = await get(owner, crypto.randomUUID());
    const malformed = await get(owner, "not-a-uuid");
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(foreign.text).toBe(malformed.text);
    expect(unknown.status).toBe(404);
  });
});

describe("POST /api/v1/exercises", () => {
  it("creates the owner's own exercise (trimmed name, version 1)", async () => {
    const owner = await createOwner();
    const response = await create(owner, { ...CUSTOM, name: "  ケーブルフライ(ロー)  " });
    expect(response.status).toBe(201);
    expect(response.json).toMatchObject({
      ...CUSTOM,
      common: false,
      archived: false,
      inUse: false,
      version: 1,
    });
    const row = await rowOf((response.json as unknown as Exercise).id);
    expect(row).toMatchObject({ ownerId: owner, catalogSlug: null, name: CUSTOM.name });
  });

  it("defaults muscleTags to none and sideMultiplier to 1", async () => {
    const owner = await createOwner();
    const { name, category, equipment, recordMode } = CUSTOM;
    const response = await create(owner, { name, category, equipment, recordMode });
    expect(response.status).toBe(201);
    expect(response.json).toMatchObject({ muscleTags: [], sideMultiplier: 1 });
  });

  it.each([
    ["blank name", { name: "   " }, "name"],
    ["name over 100 characters", { name: "あ".repeat(101) }, "name"],
    ["unknown category", { category: "neck" }, "category"],
    ["unknown equipment", { equipment: "band" }, "equipment"],
    ["unknown record mode", { recordMode: "timed" }, "recordMode"],
    ["side multiplier 3", { sideMultiplier: 3 }, "sideMultiplier"],
    ["side multiplier as a string", { sideMultiplier: "2" }, "sideMultiplier"],
    ["side multiplier 1.5", { sideMultiplier: 1.5 }, "sideMultiplier"],
    ["unknown muscle tag", { muscleTags: ["pinky"] }, "muscleTags"],
    ["duplicate muscle tag", { muscleTags: ["quadriceps", "quadriceps"] }, "muscleTags"],
  ])("refuses %s with 422 on the field", async (_label, overrides, field) => {
    const owner = await createOwner();
    const response = await create(owner, { ...CUSTOM, ...overrides });
    expect(response.status).toBe(422);
    expect(response.json?.error.code).toBe("validation_failed");
    expect(Object.keys(response.json?.error.fields ?? {}).some((key) => key.startsWith(field))).toBe(true);
  });

  it("refuses keys a client must not set (owner, catalog slug, nameEn, archived) instead of dropping them", async () => {
    const owner = await createOwner();
    for (const extra of [{ ownerId: null }, { catalogSlug: "x" }, { nameEn: "X" }, { archived: true }, { version: 1 }]) {
      expect((await create(owner, { ...CUSTOM, ...extra })).status).toBe(422);
    }
  });

  it("accepts every muscle tag of the common catalog", async () => {
    const owner = await createOwner();
    const response = await create(owner, { ...CUSTOM, muscleTags: [...MUSCLE_TAGS] });
    expect(response.status).toBe(201);
  });

  it("replays a resent request instead of creating a second exercise", async () => {
    const owner = await createOwner();
    const key = crypto.randomUUID();
    const first = await create(owner, CUSTOM, key);
    const again = await create(owner, CUSTOM, key);
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.json).toEqual(first.json);
    const rows = await db.select().from(exercises).where(eq(exercises.ownerId, owner));
    expect(rows).toHaveLength(1);
  });
});

describe("PATCH /api/v1/exercises/[id]", () => {
  it("changes only the sent keys and bumps the version", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    const response = await patch(owner, mine.id, { version: 1, name: "インクラインケーブルフライ", equipment: "machine" });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ ...mine, name: "インクラインケーブルフライ", equipment: "machine", version: 2 });
  });

  it("clears muscle tags with an explicit empty list", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    const response = await patch(owner, mine.id, { version: 1, muscleTags: [] });
    expect(response.json).toMatchObject({ muscleTags: [], version: 2 });
  });

  it("is 409 version_conflict carrying the latest exercise when the version is stale", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    await patch(owner, mine.id, { version: 1, name: "先に保存" });
    const stale = await patch(owner, mine.id, { version: 1, name: "後から保存" });
    expect(stale.status).toBe(409);
    expect(stale.json?.error).toMatchObject({ code: "version_conflict", current: { name: "先に保存", version: 2 } });
    expect(await rowOf(mine.id)).toMatchObject({ name: "先に保存", version: 2 });
  });

  it("requires the version", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    expect((await patch(owner, mine.id, { name: "x" })).status).toBe(422);
    expect((await patch(owner, mine.id, { version: 1.5, name: "x" })).status).toBe(422);
  });

  it.each([
    ["blank name", { name: " " }],
    ["unknown muscle tag", { muscleTags: ["pinky"] }],
    ["null name", { name: null }],
    ["null category", { category: null }],
    ["nameEn", { nameEn: "x" }],
  ])("refuses %s with 422", async (_label, body) => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    expect((await patch(owner, mine.id, { version: 1, ...body })).status).toBe(422);
    expect(await rowOf(mine.id)).toMatchObject({ name: CUSTOM.name, version: 1 });
  });

  it("treats a common exercise as unknown: 404 with the unknown-id body, and the row is unchanged", async () => {
    const owner = await createOwner();
    const unknown = await patch(owner, crypto.randomUUID(), { version: 1, name: "x" });
    for (const body of [{ version: 1, name: "改名" }, { version: 1, archived: true }, { version: 1, recordMode: "bodyweight" }]) {
      const response = await patch(owner, BENCH_ID, body);
      expect(response.status).toBe(404);
      expect(response.text).toBe(unknown.text);
    }
    expect(await rowOf(BENCH_ID)).toMatchObject({ name: "Barbell Bench Press", archivedAt: null, recordMode: "weighted", version: 1 });
  });

  it("treats another owner's exercise as unknown and leaves it unchanged (id and version both match)", async () => {
    const owner = await createOwner();
    const theirs = await createCustom(await createOwner());
    const unknown = await patch(owner, crypto.randomUUID(), { version: 1, name: "x" });
    const response = await patch(owner, theirs.id, { version: 1, name: "乗っ取り", archived: true });
    expect(response.status).toBe(404);
    expect(response.text).toBe(unknown.text);
    expect(await rowOf(theirs.id)).toMatchObject({ name: CUSTOM.name, archivedAt: null, version: 1 });
  });

  it("archives and restores; archiving keeps the first archive time", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    const archived = await patch(owner, mine.id, { version: 1, archived: true });
    expect(archived.json).toMatchObject({ archived: true, version: 2 });
    const firstAt = (await rowOf(mine.id))!.archivedAt;
    expect(firstAt).toBeInstanceOf(Date);

    await patch(owner, mine.id, { version: 2, archived: true });
    expect((await rowOf(mine.id))!.archivedAt).toEqual(firstAt);

    const restored = await patch(owner, mine.id, { version: 3, archived: false });
    expect(restored.json).toMatchObject({ archived: false, version: 4 });
    expect(items(await list(owner)).map((e) => e.id)).toContain(mine.id);
  });

  it("archiving an exercise with history keeps the row and the session's recorded name", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    const sessionId = await recordInSession(owner, mine.id);
    expect((await patch(owner, mine.id, { version: 1, archived: true })).status).toBe(200);

    const [recorded] = await db.select().from(workoutSessionExercises).where(eq(workoutSessionExercises.sessionId, sessionId));
    expect(recorded).toMatchObject({ exerciseId: mine.id, nameSnapshot: CUSTOM.name });
    expect(await get(owner, mine.id)).toMatchObject({ status: 200, json: { name: CUSTOM.name, archived: true, inUse: true } });
  });

  describe("record mode and side multiplier of an exercise with usage history", () => {
    it.each([
      ["recordMode", { recordMode: "bodyweight" }],
      ["sideMultiplier", { sideMultiplier: 1 }],
    ])("refuses a change of %s with 422 exercise_in_use and writes nothing", async (field, change) => {
      const owner = await createOwner();
      const mine = await createCustom(owner);
      await recordInSession(owner, mine.id);

      const response = await patch(owner, mine.id, { version: 1, name: "改名も一緒に", ...change });
      expect(response.status).toBe(422);
      expect(response.json?.error).toMatchObject({ code: "exercise_in_use" });
      expect(Object.keys(response.json?.error.fields ?? {})).toEqual([field]);
      expect(await rowOf(mine.id)).toMatchObject({ name: CUSTOM.name, recordMode: "weighted", sideMultiplier: 2, version: 1 });
    });

    it("allows resending the current values and changing everything else", async () => {
      const owner = await createOwner();
      const mine = await createCustom(owner);
      await recordInSession(owner, mine.id);

      const response = await patch(owner, mine.id, {
        version: 1,
        recordMode: "weighted",
        sideMultiplier: 2,
        name: "改名",
        category: "shoulders",
        equipment: "machine",
        muscleTags: ["anterior-deltoid"],
      });
      expect(response.status).toBe(200);
      expect(response.json).toMatchObject({ name: "改名", category: "shoulders", recordMode: "weighted", sideMultiplier: 2, inUse: true });
    });

    it("allows the change while the exercise has no history", async () => {
      const owner = await createOwner();
      const mine = await createCustom(owner);
      // Another owner's session referencing a different exercise must not count.
      await recordInSession(await createOwner(), BENCH_ID);
      const response = await patch(owner, mine.id, { version: 1, recordMode: "bodyweight", sideMultiplier: 1 });
      expect(response.status).toBe(200);
      expect(response.json).toMatchObject({ recordMode: "bodyweight", sideMultiplier: 1, inUse: false });
    });
  });
});

describe("updateExercise under concurrency", () => {
  async function waitUntilBlocked(pid: number) {
    for (let i = 0; i < 200; i++) {
      const rows = await db.execute<{ wait_event_type: string | null }>(
        sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`,
      );
      if (rows[0]?.wait_event_type === "Lock") return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`backend ${pid} never blocked on a lock`);
  }

  /** Runs `first` in a transaction held open, then `updateExercise` with `changes`, which must wait for it. */
  async function race(first: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>, owner: string, id: string, changes: Parameters<typeof updateExercise>[3]) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let done!: () => void;
    const firstDone = new Promise<void>((resolve) => (done = resolve));
    const tx1 = db.transaction(async (tx) => {
      await first(tx);
      done();
      await held;
    });
    await firstDone;

    let pid!: (n: number) => void;
    const pidKnown = new Promise<number>((resolve) => (pid = resolve));
    const tx2 = db
      .transaction(async (tx) => {
        const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
        pid(row!.pid);
        return updateExercise(tx, owner, id, changes);
      })
      .then(
        (value) => ({ value, error: undefined }),
        (error: unknown) => ({ value: undefined, error }),
      );
    await waitUntilBlocked(await pidKnown);
    release();
    await tx1;
    return tx2;
  }

  it("refuses a record mode change when a session started using the exercise while the change waited", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    const outcome = await race((tx) => recordInSession(owner, mine.id, tx), owner, mine.id, { version: 1, recordMode: "bodyweight" });
    expect(outcome.error).toMatchObject({ status: 422, code: "exercise_in_use" });
    expect(await rowOf(mine.id)).toMatchObject({ recordMode: "weighted", version: 1 });
  });

  it("is a version conflict when another save committed first with the same version", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    const outcome = await race(
      (tx) =>
        tx
          .update(exercises)
          .set({ name: "先", version: sql`${exercises.version} + 1` })
          .where(and(eq(exercises.id, mine.id), eq(exercises.version, 1))),
      owner,
      mine.id,
      { version: 1, name: "後" },
    );
    expect(outcome.error).toMatchObject({ status: 409, code: "version_conflict" });
    expect(await rowOf(mine.id)).toMatchObject({ name: "先", version: 2 });
  });
});

describe("withdrawal", () => {
  it("removes the owner's exercises with the owner and never touches the common catalog", async () => {
    const owner = await createOwner();
    const mine = await createCustom(owner);
    await db.delete(users).where(eq(users.id, owner));
    expect(await rowOf(mine.id)).toBeUndefined();
    const common = await db.select().from(exercises).where(isNull(exercises.ownerId));
    expect(common).toHaveLength(catalogExercises.length);
  });
});
