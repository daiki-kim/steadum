import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { BODY_GOAL_STATUSES as DB_STATUSES, bodyGoals, bodyRecords, profiles, users } from "@/server/db/schema";
import { bodyGoalRoutes } from "@/server/goals";
import { BODY_GOAL_STATUSES, type BodyGoal, type BodyGoalsView } from "@/shared/goals";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = bodyGoalRoutes(testAuth);
const BASE = "/api/v1/body-goals";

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

/** 2026-06-10T20:00Z: still 06-10 in UTC, already 06-11 in Tokyo. */
const NOW = new Date("2026-06-10T20:00:00Z");

function freezeClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

async function ownerIn(timezone: string): Promise<string> {
  const owner = await createOwner();
  await db.insert(profiles).values({ ownerId: owner, timezone });
  return owner;
}

async function record(ownerId: string, localDate: string, weightKg: number, bodyFatPercent: number | null = null) {
  await db.insert(bodyRecords).values({ ownerId, localDate, weightKg, bodyFatPercent });
}

const list = (owner: string) => call(routes.list.GET, BASE, { owner });
const view = async (owner: string) => (await list(owner)).json as unknown as BodyGoalsView;
const start = (owner: string, body: unknown, key = crypto.randomUUID()) => call(routes.list.POST, BASE, { method: "POST", owner, key, body });
const end = (owner: string, id: string, body: unknown, key = crypto.randomUUID()) =>
  call(routes.item.PATCH, `${BASE}/${id}`, { method: "PATCH", owner, key, body, params: { id } });
const asGoal = (response: { json?: unknown }) => response.json as unknown as BodyGoal;

async function goalRows(ownerId: string) {
  return db.select().from(bodyGoals).where(eq(bodyGoals.ownerId, ownerId)).orderBy(bodyGoals.startedAt);
}

describe("body goal statuses", () => {
  it("the shared statuses are the database's", () => {
    expect([...BODY_GOAL_STATUSES]).toEqual([...DB_STATUSES]);
  });
});

describe("POST /body-goals — start a goal (spec 9.1)", () => {
  freezeClock();

  it("requires 目標体重; 目標体脂肪率 and 達成期限 are optional; start values snapshot the latest records", async () => {
    const owner = await ownerIn("UTC");
    await record(owner, "2026-06-01", 72, 20.5);
    await record(owner, "2026-06-08", 71.4, null); // newest weight; no body fat that day
    const response = await start(owner, { targetWeightKg: 68 });
    expect(response.status).toBe(201);
    expect(asGoal(response)).toEqual({
      id: expect.any(String),
      targetWeightKg: 68,
      targetBodyFatPercent: null,
      deadline: null,
      status: "active",
      startWeightKg: 71.4,
      startBodyFatPercent: 20.5,
      startedAt: NOW.toISOString(),
      startedOn: "2026-06-10",
      endedAt: null,
      endedOn: null,
      version: 1,
    });
  });

  it("keeps the start values when the records change later (a snapshot, not a reference)", async () => {
    const owner = await ownerIn("UTC");
    await record(owner, "2026-06-01", 72, 20);
    const goal = asGoal(await start(owner, { targetWeightKg: 68, targetBodyFatPercent: 15, deadline: "2026-09-30" }));
    await db.update(bodyRecords).set({ weightKg: 75, bodyFatPercent: 25 }).where(eq(bodyRecords.ownerId, owner));
    const { active } = await view(owner);
    expect(active).toMatchObject({ id: goal.id, startWeightKg: 72, startBodyFatPercent: 20, targetBodyFatPercent: 15, deadline: "2026-09-30" });
  });

  it("starts without start values when there is no 体組成 record yet", async () => {
    const owner = await ownerIn("UTC");
    const response = await start(owner, { targetWeightKg: 60, targetBodyFatPercent: null, deadline: null });
    expect(response.status).toBe(201);
    expect(asGoal(response)).toMatchObject({ startWeightKg: null, startBodyFatPercent: null });
  });

  it("does not snapshot another owner's records", async () => {
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    await record(other, "2026-06-09", 90, 30);
    expect(asGoal(await start(owner, { targetWeightKg: 60 }))).toMatchObject({ startWeightKg: null, startBodyFatPercent: null });
  });

  it.each([
    [{}, "targetWeightKg"],
    [{ targetWeightKg: null }, "targetWeightKg"],
    [{ targetWeightKg: "68" }, "targetWeightKg"],
    [{ targetWeightKg: 0.5 }, "targetWeightKg"],
    [{ targetWeightKg: 501 }, "targetWeightKg"],
    [{ targetWeightKg: 68.123 }, "targetWeightKg"],
    [{ targetWeightKg: 68, targetBodyFatPercent: 0.5 }, "targetBodyFatPercent"],
    [{ targetWeightKg: 68, targetBodyFatPercent: 81 }, "targetBodyFatPercent"],
    [{ targetWeightKg: 68, targetBodyFatPercent: 15.25 }, "targetBodyFatPercent"],
    [{ targetWeightKg: 68, deadline: "2026-02-30" }, "deadline"],
    [{ targetWeightKg: 68, startWeightKg: 80 }, ""],
    [{ targetWeightKg: 68, status: "achieved" }, ""],
  ])("refuses %j with 422 and writes nothing", async (body, field) => {
    const owner = await ownerIn("UTC");
    const response = await start(owner, body);
    expect(response.status).toBe(422);
    if (field) expect(Object.keys(response.json!.error.fields)).toContain(field);
    expect(await goalRows(owner)).toEqual([]);
  });

  it("refuses a 達成期限 before the owner's today (422 on deadline) and accepts today itself", async () => {
    // 2026-06-11 in Tokyo at NOW.
    const owner = await ownerIn("Asia/Tokyo");
    const past = await start(owner, { targetWeightKg: 68, deadline: "2026-06-10" });
    expect(past.status).toBe(422);
    expect(past.json?.error.fields).toHaveProperty("deadline");
    const today = await start(owner, { targetWeightKg: 68, deadline: "2026-06-11" });
    expect(today.status).toBe(201);
    expect(asGoal(today).startedOn).toBe("2026-06-11");
  });

  it("refuses a second active goal with 409 active_goal_exists until the first one is ended (spec 17.3)", async () => {
    const owner = await ownerIn("UTC");
    const first = asGoal(await start(owner, { targetWeightKg: 68 }));
    const second = await start(owner, { targetWeightKg: 65 });
    expect(second.status).toBe(409);
    expect(second.json?.error.code).toBe("active_goal_exists");
    expect(await goalRows(owner)).toHaveLength(1);

    expect((await end(owner, first.id, { version: 1, status: "cancelled" })).status).toBe(200);
    const third = await start(owner, { targetWeightKg: 65 });
    expect(third.status).toBe(201);
    expect((await goalRows(owner)).map((row) => row.status)).toEqual(["cancelled", "active"]);
  });

  it("another owner's active goal does not block starting one", async () => {
    const other = await ownerIn("UTC");
    await start(other, { targetWeightKg: 80 });
    const owner = await ownerIn("UTC");
    expect((await start(owner, { targetWeightKg: 68 })).status).toBe(201);
  });

  it("replays a resent start with the same Idempotency-Key instead of answering 409", async () => {
    const owner = await ownerIn("UTC");
    const key = crypto.randomUUID();
    const first = await start(owner, { targetWeightKg: 68 }, key);
    const again = await start(owner, { targetWeightKg: 68 }, key);
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(asGoal(again).id).toBe(asGoal(first).id);
  });
});

/** Waits until some backend running a statement matching `pattern` (ILIKE) is blocked on a lock. */
async function waitUntilBlocked(pattern: string) {
  for (let i = 0; i < 300; i++) {
    const rows = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE ${pattern}`,
    );
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no statement like ${pattern} blocked on a lock`);
}

describe("concurrent starts", () => {
  it("a start that loses the one-active unique index is 409 active_goal_exists, not a 500", async () => {
    const owner = await ownerIn("UTC");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const firstInserted = new Promise<void>((resolve) => (inserted = resolve));
    // The winner: inserted but not committed, so the route's check sees no active goal.
    const winner = db.transaction(async (tx) => {
      await tx.insert(bodyGoals).values({ ownerId: owner, targetWeightKg: 70, status: "active" });
      inserted();
      await held;
    });
    await firstInserted;
    const loser = start(owner, { targetWeightKg: 65 });
    await waitUntilBlocked('%insert into "body_goals"%');
    release();
    await winner;
    const response = await loser;
    expect(response.status).toBe(409);
    expect(response.json?.error.code).toBe("active_goal_exists");
    expect((await goalRows(owner)).map((row) => row.targetWeightKg)).toEqual([70]);
  });

  it("snapshots a 体組成 correction that commits while the start waits for it (FOR SHARE), not the value before it", async () => {
    const owner = await ownerIn("UTC");
    await record(owner, "2026-06-10", 72, 20);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let updated!: () => void;
    const correctionMade = new Promise<void>((resolve) => (updated = resolve));
    const correction = db.transaction(async (tx) => {
      await tx.update(bodyRecords).set({ weightKg: 71, bodyFatPercent: 19 }).where(eq(bodyRecords.ownerId, owner));
      updated();
      await held;
    });
    await correctionMade;
    const starting = start(owner, { targetWeightKg: 68 });
    await waitUntilBlocked("%for share%");
    release();
    await correction;
    expect(asGoal(await starting)).toMatchObject({ startWeightKg: 71, startBodyFatPercent: 19 });
  });
});

describe("PATCH /body-goals/[id] — end as 達成 or 中止", () => {
  freezeClock();

  it.each(["achieved", "cancelled"] as const)("ends the active goal as %s with endedAt now and a new version", async (status) => {
    const owner = await ownerIn("Asia/Tokyo");
    const goal = asGoal(await start(owner, { targetWeightKg: 68 }));
    const response = await end(owner, goal.id, { version: goal.version, status });
    expect(response.status).toBe(200);
    expect(asGoal(response)).toEqual({ ...goal, status, endedAt: NOW.toISOString(), endedOn: "2026-06-11", version: 2 });
  });

  it("refuses a stale version with version_conflict + current and changes nothing", async () => {
    const owner = await ownerIn("UTC");
    const goal = asGoal(await start(owner, { targetWeightKg: 68 }));
    await db.update(bodyGoals).set({ version: 2 }).where(eq(bodyGoals.id, goal.id));
    const response = await end(owner, goal.id, { version: 1, status: "achieved" });
    expect(response.status).toBe(409);
    expect(response.json?.error).toMatchObject({ code: "version_conflict", current: { id: goal.id, status: "active", version: 2 } });
    expect((await goalRows(owner))[0]).toMatchObject({ status: "active", endedAt: null });
  });

  it("a goal ended elsewhere is a 409 with the ended goal, and its status and endedAt stay", async () => {
    const owner = await ownerIn("UTC");
    const goal = asGoal(await start(owner, { targetWeightKg: 68 }));
    const ended = asGoal(await end(owner, goal.id, { version: 1, status: "achieved" }));
    const again = await end(owner, goal.id, { version: 1, status: "cancelled" });
    expect(again.status).toBe(409);
    expect(again.json?.error.current).toEqual(ended);
    // Even naming the ended goal's current version, an ended goal is not ended again.
    const current = await end(owner, goal.id, { version: 2, status: "cancelled" });
    expect(current.status).toBe(409);
    expect((await goalRows(owner))[0]).toMatchObject({ status: "achieved", version: 2 });
  });

  it("another owner's goal is the same 404 as an unknown or malformed id, and is left as it is", async () => {
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    // Their goal matches every condition but the owner (id, version, active).
    const theirs = asGoal(await start(other, { targetWeightKg: 80 }));
    const foreign = await end(owner, theirs.id, { version: 1, status: "achieved" });
    const unknown = await end(owner, crypto.randomUUID(), { version: 1, status: "achieved" });
    const malformed = await end(owner, "not-a-uuid", { version: 1, status: "achieved" });
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(malformed.text).toBe(unknown.text);
    expect((await goalRows(other))[0]).toMatchObject({ status: "active", version: 1, endedAt: null });
  });

  it.each([
    [{ version: 1, status: "active" }],
    [{ version: 1 }],
    [{ status: "achieved" }],
    [{ version: 1, status: "achieved", targetWeightKg: 60 }],
    [{ version: 1.5, status: "achieved" }],
  ])("refuses %j with 422", async (body) => {
    const owner = await ownerIn("UTC");
    const goal = asGoal(await start(owner, { targetWeightKg: 68 }));
    const response = await end(owner, goal.id, body);
    expect(response.status).toBe(422);
    expect((await goalRows(owner))[0]).toMatchObject({ status: "active", version: 1 });
  });
});

describe("GET /body-goals — current values and history (spec 9.2)", () => {
  freezeClock();

  it("returns today, the active goal, the current values and ended goals most recently ended first", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const empty = await view(owner);
    expect(empty).toEqual({ today: "2026-06-11", current: { weight: null, bodyFat: null }, active: null, past: [] });

    await record(owner, "2026-06-01", 72, 20);
    const first = asGoal(await start(owner, { targetWeightKg: 70 }));
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    const firstEnded = asGoal(await end(owner, first.id, { version: 1, status: "achieved" }));
    const second = asGoal(await start(owner, { targetWeightKg: 68 }));
    vi.setSystemTime(new Date(NOW.getTime() + 120_000));
    const secondEnded = asGoal(await end(owner, second.id, { version: 1, status: "cancelled" }));
    const third = asGoal(await start(owner, { targetWeightKg: 66, targetBodyFatPercent: 15 }));
    await record(owner, "2026-06-10", 70.5, null); // newest weight; body fat stays the 06-01 value

    const other = await ownerIn("UTC");
    await start(other, { targetWeightKg: 90 });
    await record(other, "2026-06-11", 95, 35);

    expect(await view(owner)).toEqual({
      today: "2026-06-11",
      current: { weight: { date: "2026-06-10", value: 70.5 }, bodyFat: { date: "2026-06-01", value: 20 } },
      active: third,
      past: [secondEnded, firstEnded],
    });
  });

  it("follows a corrected 体組成 record (the 目標差分 of spec 17.3 uses the current record)", async () => {
    const owner = await ownerIn("UTC");
    await record(owner, "2026-06-10", 72, 20);
    await start(owner, { targetWeightKg: 68 });
    await db
      .update(bodyRecords)
      .set({ weightKg: 71 })
      .where(and(eq(bodyRecords.ownerId, owner), eq(bodyRecords.localDate, "2026-06-10")));
    expect((await view(owner)).current.weight).toEqual({ date: "2026-06-10", value: 71 });
  });
});

describe("withdrawal", () => {
  it("deleting the user deletes their goals (ON DELETE CASCADE)", async () => {
    const owner = await ownerIn("UTC");
    await start(owner, { targetWeightKg: 68 });
    await db.delete(users).where(eq(users.id, owner));
    expect(await goalRows(owner)).toEqual([]);
  });
});
