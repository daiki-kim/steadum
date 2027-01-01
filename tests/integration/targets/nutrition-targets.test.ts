import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { nutritionTargets, profiles } from "@/server/db/schema";
import {
  getCurrentTarget,
  getTargetForDate,
  listTargets,
  nutritionTargetRoutes,
  setTarget,
} from "@/server/targets";
import { gramsFromSplit } from "@/shared/nutrition-targets";
import { addDays } from "@/shared/time";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = nutritionTargetRoutes(testAuth);
const PATH = "/api/v1/nutrition-targets";

/** What a save sends (kcal and whole-percent shares, DESIGN-7) … */
const A = { calories: 2200, proteinPct: 25, fatPct: 25, carbPct: 50 };
const B = { calories: 1900, proteinPct: 30, fatPct: 20, carbPct: 50 };
/** … and the set it stores: grams rounded half up (137.5 → 138, 61.1 → 61; 142.5 → 143, 237.5 → 238). */
const A_SET = { ...A, proteinG: 138, fatG: 61, carbG: 275 };
const B_SET = { ...B, proteinG: 143, fatG: 42, carbG: 238 };
/** A set saved before percentages existed: grams only (spec 7.6: shown as saved). */
const LEGACY = { calories: 1800, proteinG: 120.5, fatG: 50, carbG: 210 };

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

async function ownerIn(timezone: string): Promise<string> {
  const owner = await createOwner();
  await db.insert(profiles).values({ ownerId: owner, timezone });
  return owner;
}

async function insertSet(ownerId: string, effectiveFrom: string, values: { calories: number; proteinG: number; fatG: number; carbG: number; proteinPct?: number; fatPct?: number; carbPct?: number } = A_SET) {
  await db.insert(nutritionTargets).values({ ownerId, effectiveFrom, ...values });
}

/** 2026-06-10T13:00Z: still 06-10 in UTC, already 06-11 in Tokyo and Kiritimati. */
const NOW = new Date("2026-06-10T13:00:00Z");
const TODAY_UTC = "2026-06-10";

/** Pins the clock the routes read (only `Date`, so the database driver's timers keep running). */
function freezeClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

function post(owner: string, body: unknown, key = crypto.randomUUID()) {
  return call(routes.POST, PATH, { method: "POST", owner, key, body });
}

describe("getTargetForDate", () => {
  it("returns the latest set whose effective date is on or before the day", async () => {
    const owner = await createOwner();
    await insertSet(owner, "2026-01-01", A_SET);
    await insertSet(owner, "2026-03-01", B_SET);

    expect(await getTargetForDate(db, owner, "2025-12-31")).toBeNull();
    expect(await getTargetForDate(db, owner, "2026-01-01")).toMatchObject({ effectiveFrom: "2026-01-01", ...A_SET });
    expect(await getTargetForDate(db, owner, "2026-02-28")).toMatchObject({ effectiveFrom: "2026-01-01", ...A_SET });
    expect(await getTargetForDate(db, owner, "2026-03-01")).toMatchObject({ effectiveFrom: "2026-03-01", ...B_SET });
    expect(await getTargetForDate(db, owner, "2027-01-01")).toMatchObject({ effectiveFrom: "2026-03-01", ...B_SET });
  });

  it("never returns another owner's set", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await insertSet(other, "2026-01-01", A_SET);
    expect(await getTargetForDate(db, owner, "2026-06-01")).toBeNull();
  });
});

describe("setTarget", () => {
  it("starts the new set today in the owner's time zone and leaves past days on the old set", async () => {
    // 2026-06-10T20:00Z is already 06-11 in Tokyo but still 06-10 in UTC.
    const now = new Date("2026-06-10T20:00:00Z");
    const owner = await ownerIn("Asia/Tokyo");
    await insertSet(owner, "2026-05-01", A_SET);

    const { target, created } = await setTarget(db, owner, B, null, now);
    expect(created).toBe(true);
    expect(target).toMatchObject({ effectiveFrom: "2026-06-11", ...B_SET, version: 1 });

    expect(await getTargetForDate(db, owner, "2026-06-10")).toMatchObject({ effectiveFrom: "2026-05-01", ...A_SET });
    expect(await getTargetForDate(db, owner, "2026-06-11")).toMatchObject(B);
    expect(await getCurrentTarget(db, owner, now)).toMatchObject({ today: "2026-06-11", target: { ...B_SET } });
  });

  it("replaces today's set when saved twice on the same day (one current set)", async () => {
    const now = new Date("2026-06-10T03:00:00Z");
    const owner = await ownerIn("UTC");
    const first = await setTarget(db, owner, A, null, now);
    const second = await setTarget(db, owner, B, first.target.version, now);

    expect(second.created).toBe(false);
    expect(second.target.id).toBe(first.target.id);
    expect(second.target).toMatchObject({ effectiveFrom: "2026-06-10", ...B_SET, version: 2 });
    const rows = await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner));
    expect(rows).toHaveLength(1);
  });

  it("drops sets dated after today (left by a time zone change) so the saved set is current", async () => {
    const now = new Date("2026-06-10T12:00:00Z");
    const owner = await ownerIn("UTC");
    await insertSet(owner, "2026-06-01", A_SET);
    await insertSet(owner, "2026-06-11", A_SET);

    await setTarget(db, owner, B, null, now);

    expect((await listTargets(db, owner)).map((t) => t.effectiveFrom)).toEqual(["2026-06-10", "2026-06-01"]);
    expect(await getCurrentTarget(db, owner, now)).toMatchObject({ target: { ...B_SET } });
    expect(await getTargetForDate(db, owner, "2026-06-30")).toMatchObject(B);
  });

  it("uses Asia/Tokyo when the owner has no profile row", async () => {
    const owner = await createOwner();
    const { target } = await setTarget(db, owner, A, null, new Date("2026-06-10T20:00:00Z"));
    expect(target.effectiveFrom).toBe("2026-06-11");
  });

  it("falls back to Asia/Tokyo when the stored zone is unknown", async () => {
    const owner = await ownerIn("Mars/Olympus_Mons");
    const { target } = await setTarget(db, owner, A, null, new Date("2026-06-10T20:00:00Z"));
    expect(target.effectiveFrom).toBe("2026-06-11");
  });

  it("removes only the caller's own future sets", async () => {
    const now = new Date("2026-06-10T12:00:00Z");
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    await insertSet(other, "2026-06-11", A_SET);

    await setTarget(db, owner, B, null, now);

    expect((await listTargets(db, other)).map((t) => t.effectiveFrom)).toEqual(["2026-06-11"]);
  });

  it("refuses a stale version of today's set with version_conflict and writes nothing", async () => {
    const now = new Date("2026-06-10T12:00:00Z");
    const owner = await ownerIn("UTC");
    const first = await setTarget(db, owner, A, null, now);
    await setTarget(db, owner, B, first.target.version, now);

    for (const stale of [first.target.version, null]) {
      const error = await setTarget(db, owner, A, stale, now).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toMatchObject({
        status: 409,
        code: "version_conflict",
        current: { effectiveFrom: "2026-06-10", ...B_SET, version: 2 },
      });
    }
    expect(await getTargetForDate(db, owner, "2026-06-10")).toMatchObject({ ...B_SET, version: 2 });
  });

  describe("a save that waits on another transaction's uncommitted save", () => {
    const now = new Date("2026-06-10T12:00:00Z");

    /** Resolves once backend `pid` is blocked on a lock (so the race is real, not sequential). */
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

    /**
     * tx1 saves `first` and holds its commit; tx2 then saves `second` and must
     * block on tx1's row; tx1 commits; tx2's outcome is returned.
     */
    async function race(owner: string, first: number | null, second: number | null) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let saved!: () => void;
      const firstSaved = new Promise<void>((resolve) => (saved = resolve));
      const tx1 = db.transaction(async (tx) => {
        await setTarget(tx, owner, A, first, now);
        saved();
        await held;
      });
      await firstSaved;

      let pid!: (n: number) => void;
      const pidKnown = new Promise<number>((resolve) => (pid = resolve));
      const tx2 = db
        .transaction(async (tx) => {
          const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
          pid(row!.pid);
          return setTarget(tx, owner, B, second, now);
        })
        .then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      await waitUntilBlocked(await pidKnown);
      release();
      await tx1;
      return tx2;
    }

    it("first save of the day: the second one gets version_conflict", async () => {
      const owner = await ownerIn("UTC");
      const outcome = await race(owner, null, null);
      expect(outcome).toMatchObject({
        ok: false,
        error: { status: 409, code: "version_conflict", current: { ...A_SET, version: 1 } },
      });
      expect(await listTargets(db, owner)).toMatchObject([{ ...A_SET, version: 1 }]);
    });

    it("update from the same version: the second one gets version_conflict (no lost update)", async () => {
      const owner = await ownerIn("UTC");
      await setTarget(db, owner, B, null, now);
      const outcome = await race(owner, 1, 1);
      expect(outcome).toMatchObject({
        ok: false,
        error: { status: 409, code: "version_conflict", current: { ...A_SET, version: 2 } },
      });
      expect(await listTargets(db, owner)).toMatchObject([{ ...A_SET, version: 2 }]);
    });
  });

  it("starts a new day's set without checking the version of an earlier set", async () => {
    const owner = await ownerIn("UTC");
    const yesterday = await setTarget(db, owner, A, null, new Date("2026-06-09T12:00:00Z"));
    const today = await setTarget(db, owner, B, yesterday.target.version + 5, new Date("2026-06-10T12:00:00Z"));
    expect(today).toMatchObject({ created: true, target: { effectiveFrom: "2026-06-10", ...B_SET, version: 1 } });
  });
});

describe("listTargets", () => {
  it("lists the owner's sets newest first", async () => {
    const owner = await createOwner();
    await insertSet(owner, "2026-02-01", B_SET);
    await insertSet(owner, "2026-01-01", A_SET);
    await insertSet(await createOwner(), "2026-03-01", A_SET);
    expect((await listTargets(db, owner)).map((t) => t.effectiveFrom)).toEqual(["2026-02-01", "2026-01-01"]);
  });
});

describe("GET /api/v1/nutrition-targets", () => {
  freezeClock();

  it("returns 401 without a user", async () => {
    const res = await call(routes.GET, PATH);
    expect(res.status).toBe(401);
  });

  it("returns the set in force on ?date=, including past days after a change", async () => {
    const owner = await createOwner();
    await insertSet(owner, "2026-01-01", A_SET);
    await insertSet(owner, "2026-03-01", B_SET);

    const past = await call(routes.GET, `${PATH}?date=2026-02-15`, { owner });
    expect(past.status).toBe(200);
    expect(past.json).toEqual({
      date: "2026-02-15",
      target: { id: expect.any(String), effectiveFrom: "2026-01-01", ...A_SET, version: 1 },
    });

    const later = await call(routes.GET, `${PATH}?date=2026-03-02`, { owner });
    expect(later.json).toMatchObject({ date: "2026-03-02", target: { effectiveFrom: "2026-03-01", ...B_SET } });
  });

  it("returns target null when no set is in force", async () => {
    const owner = await createOwner();
    const res = await call(routes.GET, `${PATH}?date=2026-02-15`, { owner });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ date: "2026-02-15", target: null });
  });

  it("defaults to today in the owner's time zone, not UTC", async () => {
    const owner = await ownerIn("Pacific/Kiritimati");
    await insertSet(owner, "2026-06-10", A_SET);
    await insertSet(owner, "2026-06-11", B_SET);
    const res = await call(routes.GET, PATH, { owner });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ date: "2026-06-11", target: { effectiveFrom: "2026-06-11", ...B_SET } });
  });

  it.each(["2026-02-30", "2026-2-1", "", "today"])("rejects date=%j with 422", async (date) => {
    const owner = await createOwner();
    const res = await call(routes.GET, `${PATH}?date=${encodeURIComponent(date)}`, { owner });
    expect(res.status).toBe(422);
    expect(res.json?.error.fields).toHaveProperty("date");
  });
});

describe("POST /api/v1/nutrition-targets", () => {
  freezeClock();

  it("creates today's set (201) and replaces it on a second save (200)", async () => {
    const owner = await ownerIn("UTC");

    const first = await post(owner, { ...A, version: null });
    expect(first.status).toBe(201);
    expect(first.json).toEqual({ id: expect.any(String), effectiveFrom: TODAY_UTC, ...A_SET, version: 1 });

    const second = await post(owner, { ...B, version: 1 });
    expect(second.status).toBe(200);
    expect(second.json).toEqual({ id: first.json?.id, effectiveFrom: TODAY_UTC, ...B_SET, version: 2 });

    const current = await call(routes.GET, PATH, { owner });
    expect(current.json).toMatchObject({ date: TODAY_UTC, target: { ...B_SET } });
  });

  it("returns 409 version_conflict with today's set when the version is stale", async () => {
    const owner = await ownerIn("UTC");
    await post(owner, { ...A, version: null });
    await post(owner, { ...B, version: 1 });

    const stale = await post(owner, { ...A, version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.json?.error).toMatchObject({
      code: "version_conflict",
      current: { effectiveFrom: TODAY_UTC, ...B_SET, version: 2 },
    });
    const unseen = await post(owner, { ...A, version: null });
    expect(unseen.status).toBe(409);
    expect(await getTargetForDate(db, owner, TODAY_UTC)).toMatchObject({ ...B_SET, version: 2 });
  });

  it("keeps the previous set for yesterday after a change today", async () => {
    const owner = await ownerIn("UTC");
    const yesterday = addDays(TODAY_UTC, -1);
    await insertSet(owner, yesterday, A_SET);

    expect((await post(owner, { ...B, version: 1 })).status).toBe(201);
    const res = await call(routes.GET, `${PATH}?date=${yesterday}`, { owner });
    expect(res.json).toMatchObject({ target: { effectiveFrom: yesterday, ...A_SET } });
  });

  it("requires an Idempotency-Key and replays the first response", async () => {
    const owner = await ownerIn("UTC");
    const missing = await call(routes.POST, PATH, { method: "POST", owner, body: { ...A, version: null } });
    expect(missing.status).toBe(400);

    const first = await post(owner, { ...A, version: null }, "same-key");
    const replay = await post(owner, { ...A, version: null }, "same-key");
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(replay.json).toEqual(first.json);
  });

  it("requires the kcal, the three percents and the version", async () => {
    const owner = await ownerIn("UTC");
    const res = await post(owner, { calories: 2000, proteinPct: 20, fatPct: 25 });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json?.error.fields ?? {}).sort()).toEqual(["carbPct", "version"]);
    expect(await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner))).toEqual([]);
  });

  it("stores the grams the shared rule derives (what the editor previewed)", async () => {
    const owner = await ownerIn("UTC");
    const split = { proteinPct: 27, fatPct: 25, carbPct: 48 };
    const res = await post(owner, { calories: 1800, ...split, version: null });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ calories: 1800, ...split, ...gramsFromSplit(1800, split) });
    // 1,800 × 27 % ÷ 4 = 121.5 → 122 (half up); 1,800 × 25 % ÷ 9 = 50; 1,800 × 48 % ÷ 4 = 216.
    const [row] = await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner));
    expect(row).toMatchObject({ calories: 1800, proteinG: 122, fatG: 50, carbG: 216, proteinPct: 27, fatPct: 25, carbPct: 48 });
  });

  it.each([
    [{ proteinPct: 20, fatPct: 25, carbPct: 54 }, 99],
    [{ proteinPct: 20, fatPct: 25, carbPct: 56 }, 101],
    [{ proteinPct: 0, fatPct: 0, carbPct: 0 }, 0],
  ])("refuses a split totalling %j (%i %%) with 422 pfcTotal and saves nothing", async (split) => {
    const owner = await ownerIn("UTC");
    const res = await post(owner, { calories: 2000, ...split, version: null });
    expect(res.status).toBe(422);
    expect(res.json?.error.code).toBe("validation_failed");
    expect(Object.keys(res.json?.error.fields ?? {})).toEqual(["pfcTotal"]);
    expect(await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner))).toEqual([]);
  });

  it("accepts a total of exactly 100, with a 0 share and at the kcal bounds", async () => {
    const owner = await ownerIn("UTC");
    expect((await post(owner, { calories: 1, proteinPct: 0, fatPct: 0, carbPct: 100, version: null })).status).toBe(201);
    const top = await post(owner, { calories: 20_000, proteinPct: 100, fatPct: 0, carbPct: 0, version: 1 });
    expect(top.status).toBe(200);
    expect(top.json).toMatchObject({ calories: 20_000, proteinG: 5000, fatG: 0, carbG: 0, proteinPct: 100, fatPct: 0, carbPct: 0 });
  });

  it.each([
    ["calories", 0],
    ["calories", -1],
    ["calories", 20_001],
    ["calories", 2000.5],
    ["calories", "2000"],
    ["proteinPct", -1],
    ["proteinPct", 101],
    ["proteinPct", 20.5],
    ["fatPct", null],
    ["carbPct", "55"],
    ["carbPct", 1e21],
    ["version", 0],
    ["version", 1.5],
    ["version", 2_147_483_648],
  ])("rejects %s=%j with 422 on that field", async (field, value) => {
    const owner = await ownerIn("UTC");
    const res = await post(owner, { ...A, version: null, [field]: value });
    expect(res.status).toBe(422);
    expect(Object.keys(res.json?.error.fields ?? {})).toEqual([field]);
  });

  it.each(["proteinG", "fatG", "carbG", "sugarG", "fiberG", "saltG", "effectiveFrom", "ownerId"])("rejects the unknown key %s", async (key) => {
    const owner = await ownerIn("UTC");
    const res = await post(owner, { ...A, version: null, [key]: key === "effectiveFrom" ? "2020-01-01" : 1 });
    expect(res.status).toBe(422);
    expect(res.json?.error.fields?._root).toContain(`"${key}"`);
    expect(await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner))).toEqual([]);
  });

  it("refuses the old gram body (the grams are derived, never sent)", async () => {
    const owner = await ownerIn("UTC");
    const res = await post(owner, { calories: 2000, proteinG: 100, fatG: 56, carbG: 275, version: null });
    expect(res.status).toBe(422);
    expect(await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner))).toEqual([]);
  });

  it("shows a set saved in grams only as it was: its grams, null percents, past days unchanged after a new save", async () => {
    const owner = await ownerIn("UTC");
    const yesterday = addDays(TODAY_UTC, -1);
    await insertSet(owner, yesterday, LEGACY);
    const before = await db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner));

    const past = await call(routes.GET, `${PATH}?date=${yesterday}`, { owner });
    expect(past.json?.target).toEqual({ id: expect.any(String), effectiveFrom: yesterday, ...LEGACY, proteinPct: null, fatPct: null, carbPct: null, version: 1 });

    expect((await post(owner, { ...A, version: null })).status).toBe(201);
    const after = await db.select().from(nutritionTargets).where(and(eq(nutritionTargets.ownerId, owner), eq(nutritionTargets.effectiveFrom, yesterday)));
    expect(after).toEqual(before);
    const again = await call(routes.GET, `${PATH}?date=${yesterday}`, { owner });
    expect(again.json?.target).toEqual(past.json?.target);
  });

  it("only touches the caller's own sets, today's and future ones", async () => {
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    const tomorrow = addDays(TODAY_UTC, 1);
    await insertSet(other, TODAY_UTC, A_SET);
    await insertSet(other, tomorrow, A_SET);

    expect((await post(owner, { ...B, version: null })).status).toBe(201);
    const otherRows = await listTargets(db, other);
    expect(otherRows.map((t) => [t.effectiveFrom, t.calories, t.version])).toEqual([
      [tomorrow, A.calories, 1],
      [TODAY_UTC, A.calories, 1],
    ]);
  });
});
