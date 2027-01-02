import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { bodyRecordRoutes, saveRecord } from "@/server/body";
import { closeAllDbClients } from "@/server/db/client";
import { bodyRecords, profiles, users } from "@/server/db/schema";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = bodyRecordRoutes(testAuth);
const BASE = "/api/v1/body-records";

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

async function ownerIn(timezone: string): Promise<string> {
  const owner = await createOwner();
  await db.insert(profiles).values({ ownerId: owner, timezone });
  return owner;
}

async function insertRecord(ownerId: string, localDate: string, weightKg: number, bodyFatPercent: number | null = null) {
  await db.insert(bodyRecords).values({ ownerId, localDate, weightKg, bodyFatPercent });
}

async function rowsOf(ownerId: string) {
  return db
    .select({ date: bodyRecords.localDate, weightKg: bodyRecords.weightKg, bodyFatPercent: bodyRecords.bodyFatPercent, version: bodyRecords.version })
    .from(bodyRecords)
    .where(eq(bodyRecords.ownerId, ownerId))
    .orderBy(bodyRecords.localDate);
}

function put(owner: string, date: string, body: unknown, key = crypto.randomUUID()) {
  return call(routes.item.PUT, `${BASE}/${date}`, { method: "PUT", owner, key, body, params: { date } });
}

function getOne(owner: string, date: string) {
  return call(routes.item.GET, `${BASE}/${date}`, { owner, params: { date } });
}

const NO_BODY = Symbol("no body");

function remove(owner: string, date: string, version: unknown = 1, key = crypto.randomUUID()) {
  const body = version === NO_BODY ? undefined : typeof version === "object" && version !== null ? version : { version };
  return call(routes.item.DELETE, `${BASE}/${date}`, { method: "DELETE", owner, key, params: { date }, body });
}

function list(owner: string, query = "") {
  return call(routes.list.GET, `${BASE}${query}`, { owner });
}

function trend(owner: string, query = "") {
  return call(routes.trend.GET, `${BASE}/trend${query}`, { owner });
}

describe("PUT /body-records/[date] — one record per local date (spec 8.1)", () => {
  freezeClock();

  it("creates the day's record (201) with weight required and 体脂肪率 optional", async () => {
    const owner = await ownerIn("UTC");
    const withFat = await put(owner, "2026-06-10", { weightKg: 70.25, bodyFatPercent: 18.5, version: null });
    expect(withFat.status).toBe(201);
    expect(withFat.json).toEqual({ date: "2026-06-10", weightKg: 70.25, bodyFatPercent: 18.5, version: 1, firstOfKind: true });

    const withoutFat = await put(owner, "2026-06-09", { weightKg: 71, bodyFatPercent: null, version: null });
    expect(withoutFat.status).toBe(201);
    expect(withoutFat.json).toEqual({ date: "2026-06-09", weightKg: 71, bodyFatPercent: null, version: 1, firstOfKind: false });
  });

  it("refuses a re-entry for a day that has a record unless it names that record's version (confirm, then update)", async () => {
    const owner = await ownerIn("UTC");
    await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: 18, version: null });

    const unconfirmed = await put(owner, "2026-06-10", { weightKg: 69.5, bodyFatPercent: null, version: null });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.json?.error).toMatchObject({
      code: "version_conflict",
      current: { date: "2026-06-10", weightKg: 70, bodyFatPercent: 18, version: 1 },
    });
    expect(await rowsOf(owner)).toEqual([{ date: "2026-06-10", weightKg: 70, bodyFatPercent: 18, version: 1 }]);

    const confirmed = await put(owner, "2026-06-10", { weightKg: 69.5, bodyFatPercent: null, version: 1 });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json).toEqual({ date: "2026-06-10", weightKg: 69.5, bodyFatPercent: null, version: 2, firstOfKind: false });
    expect(await rowsOf(owner)).toEqual([{ date: "2026-06-10", weightKg: 69.5, bodyFatPercent: null, version: 2 }]);
  });

  it("refuses a stale version with version_conflict and writes nothing", async () => {
    const owner = await ownerIn("UTC");
    await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null });
    await put(owner, "2026-06-10", { weightKg: 71, bodyFatPercent: null, version: 1 });

    const stale = await put(owner, "2026-06-10", { weightKg: 72, bodyFatPercent: null, version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.json?.error).toMatchObject({ code: "version_conflict", current: { weightKg: 71, version: 2 } });
    expect(await rowsOf(owner)).toMatchObject([{ weightKg: 71, version: 2 }]);
  });

  it("is 404 when the version names a record that has since been deleted", async () => {
    const owner = await ownerIn("UTC");
    await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null });
    await remove(owner, "2026-06-10");
    const res = await put(owner, "2026-06-10", { weightKg: 71, bodyFatPercent: null, version: 1 });
    expect(res.status).toBe(404);
    expect(await rowsOf(owner)).toEqual([]);
  });

  it("updates only the caller's record: another user's record of the same date and version stays", async () => {
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    await insertRecord(other, "2026-06-01", 80, 25);

    expect((await put(owner, "2026-06-01", { weightKg: 69, bodyFatPercent: null, version: 1 })).status).toBe(200);
    expect(await rowsOf(other)).toEqual([{ date: "2026-06-01", weightKg: 80, bodyFatPercent: 25, version: 1 }]);
  });

  it("allows past days (訂正) and today in the owner's time zone, but not a future day", async () => {
    // NOW is 06-10 in UTC but 06-11 in Tokyo.
    const tokyo = await ownerIn("Asia/Tokyo");
    expect((await put(tokyo, "2026-06-11", { weightKg: 70, bodyFatPercent: null, version: null })).status).toBe(201);
    expect((await put(tokyo, "2025-01-01", { weightKg: 70, bodyFatPercent: null, version: null })).status).toBe(201);

    const utc = await ownerIn("UTC");
    const future = await put(utc, "2026-06-11", { weightKg: 70, bodyFatPercent: null, version: null });
    expect(future.status).toBe(422);
    expect(future.json?.error).toMatchObject({ code: "validation_failed", fields: { date: expect.any(String) } });
    expect(await rowsOf(utc)).toEqual([]);
  });

  it("uses Asia/Tokyo when the owner has no profile row", async () => {
    const owner = await createOwner();
    expect((await put(owner, "2026-06-11", { weightKg: 70, bodyFatPercent: null, version: null })).status).toBe(201);
    expect((await put(owner, "2026-06-12", { weightKg: 70, bodyFatPercent: null, version: null })).status).toBe(422);
  });

  it.each([
    ["weight missing", { bodyFatPercent: null, version: null }, "weightKg"],
    ["weight null", { weightKg: null, bodyFatPercent: null, version: null }, "weightKg"],
    ["weight as a string", { weightKg: "70", bodyFatPercent: null, version: null }, "weightKg"],
    ["weight 0", { weightKg: 0, bodyFatPercent: null, version: null }, "weightKg"],
    ["weight below 1", { weightKg: 0.9, bodyFatPercent: null, version: null }, "weightKg"],
    ["weight above 500", { weightKg: 500.01, bodyFatPercent: null, version: null }, "weightKg"],
    ["weight with 3 decimals", { weightKg: 70.125, bodyFatPercent: null, version: null }, "weightKg"],
    ["body fat omitted", { weightKg: 70, version: null }, "bodyFatPercent"],
    ["body fat below 1", { weightKg: 70, bodyFatPercent: 0.5, version: null }, "bodyFatPercent"],
    ["body fat above 80", { weightKg: 70, bodyFatPercent: 80.1, version: null }, "bodyFatPercent"],
    ["body fat with 2 decimals", { weightKg: 70, bodyFatPercent: 18.25, version: null }, "bodyFatPercent"],
    ["version omitted", { weightKg: 70, bodyFatPercent: null }, "version"],
    ["version 0", { weightKg: 70, bodyFatPercent: null, version: 0 }, "version"],
    ["version beyond int4", { weightKg: 70, bodyFatPercent: null, version: 2 ** 31 }, "version"],
  ])("refuses %s with 422 on the field", async (_name, body, field) => {
    const owner = await ownerIn("UTC");
    const res = await put(owner, "2026-06-10", body);
    expect(res.status).toBe(422);
    expect(Object.keys(res.json?.error.fields ?? {})).toContain(field);
    expect(await rowsOf(owner)).toEqual([]);
  });

  it("refuses unknown keys (no silently dropped date or note)", async () => {
    const owner = await ownerIn("UTC");
    const res = await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null, date: "2026-06-01" });
    expect(res.status).toBe(422);
  });

  it("accepts the bounds", async () => {
    const owner = await ownerIn("UTC");
    expect((await put(owner, "2026-06-01", { weightKg: 1, bodyFatPercent: 1, version: null })).status).toBe(201);
    expect((await put(owner, "2026-06-02", { weightKg: 500, bodyFatPercent: 80, version: null })).status).toBe(201);
  });

  it.each(["2026-02-30", "20260610", "today", "2026-6-1"])("is the same 404 as an unknown record for the malformed date %s", async (date) => {
    const owner = await ownerIn("UTC");
    const res = await put(owner, date, { weightKg: 70, bodyFatPercent: null, version: null });
    expect(res.status).toBe(404);
    expect(res.json).toEqual((await getOne(owner, "2026-06-01")).json);
  });

  it("replays a retried save with the same key instead of failing it as a re-entry", async () => {
    const owner = await ownerIn("UTC");
    const key = crypto.randomUUID();
    const first = await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null }, key);
    const again = await put(owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null, version: null }, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await rowsOf(owner)).toHaveLength(1);
  });

  it("is 401 without a user", async () => {
    const res = await call(routes.item.PUT, `${BASE}/2026-06-10`, {
      method: "PUT",
      key: crypto.randomUUID(),
      body: { weightKg: 70, bodyFatPercent: null, version: null },
      params: { date: "2026-06-10" },
    });
    expect(res.status).toBe(401);
  });
});

describe("saveRecord under concurrency", () => {
  const now = new Date("2026-06-10T12:00:00Z");

  /** Resolves once backend `pid` is blocked on a lock (so the race is real, not sequential). */
  async function waitUntilBlocked(pid: number) {
    for (let i = 0; i < 200; i++) {
      const rows = await db.execute<{ wait_event_type: string | null }>(sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`);
      if (rows[0]?.wait_event_type === "Lock") return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`backend ${pid} never blocked on a lock`);
  }

  /** tx1 saves 70 kg and holds its commit; tx2 saves 75 kg, blocks on tx1, then tx1 commits. */
  async function race(owner: string, first: number | null, second: number | null) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let saved!: () => void;
    const firstSaved = new Promise<void>((resolve) => (saved = resolve));
    const tx1 = db.transaction(async (tx) => {
      await saveRecord(tx, owner, "2026-06-10", { weightKg: 70, bodyFatPercent: null }, first, now);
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
        return saveRecord(tx, owner, "2026-06-10", { weightKg: 75, bodyFatPercent: null }, second, now);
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

  it("two first entries of the same day: the second gets version_conflict, one record remains", async () => {
    const owner = await ownerIn("UTC");
    const outcome = await race(owner, null, null);
    expect(outcome).toMatchObject({ ok: false, error: { status: 409, code: "version_conflict", current: { weightKg: 70, version: 1 } } });
    expect(await rowsOf(owner)).toMatchObject([{ weightKg: 70, version: 1 }]);
  });

  it("two updates from the same version: the second gets version_conflict (no lost update)", async () => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-10", 60);
    const outcome = await race(owner, 1, 1);
    expect(outcome).toMatchObject({ ok: false, error: { status: 409, code: "version_conflict", current: { weightKg: 70, version: 2 } } });
    expect(await rowsOf(owner)).toMatchObject([{ weightKg: 70, version: 2 }]);
  });
});

describe("GET /body-records/[date]", () => {
  it("returns the caller's record, and the same 404 for a day without one and for another user's day", async () => {
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70.5, 20);
    await insertRecord(other, "2026-06-02", 80);

    const mine = await getOne(owner, "2026-06-01");
    expect(mine.status).toBe(200);
    expect(mine.json).toEqual({ date: "2026-06-01", weightKg: 70.5, bodyFatPercent: 20, version: 1 });

    const empty = await getOne(owner, "2026-06-03");
    const foreign = await getOne(owner, "2026-06-02");
    expect(empty.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(empty.text);
  });
});

describe("DELETE /body-records/[date]", () => {
  it("deletes only the caller's record of that day (204); another user's record of the same date stays", async () => {
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    await insertRecord(owner, "2026-06-02", 71);
    await insertRecord(other, "2026-06-01", 80);

    const res = await remove(owner, "2026-06-01");
    expect(res.status).toBe(204);
    expect((await rowsOf(owner)).map((r) => r.date)).toEqual(["2026-06-02"]);
    expect(await rowsOf(other)).toMatchObject([{ date: "2026-06-01", weightKg: 80 }]);
  });

  it("is 404 for a day without a record, and a retry with the same key replays the 204", async () => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    const key = crypto.randomUUID();
    expect((await remove(owner, "2026-06-01", 1, key)).status).toBe(204);
    const replay = await remove(owner, "2026-06-01", 1, key);
    expect(replay.status).toBe(204);
    expect((await remove(owner, "2026-06-01")).status).toBe(404);
  });

  it("refuses a stale version with version_conflict carrying the record as it is now, and keeps the record", async () => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    // Corrected in another tab after this one showed version 1 in its delete dialog.
    expect((await put(owner, "2026-06-01", { weightKg: 68, bodyFatPercent: 15, version: 1 })).status).toBe(200);

    const stale = await remove(owner, "2026-06-01", 1);
    expect(stale.status).toBe(409);
    expect(stale.json?.error).toMatchObject({
      code: "version_conflict",
      current: { date: "2026-06-01", weightKg: 68, bodyFatPercent: 15, version: 2 },
    });
    expect(await rowsOf(owner)).toMatchObject([{ date: "2026-06-01", weightKg: 68, version: 2 }]);

    expect((await remove(owner, "2026-06-01", 2)).status).toBe(204);
    expect(await rowsOf(owner)).toEqual([]);
  });

  it("does not delete a record entered again after the one the user confirmed was deleted", async () => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    await db.update(bodyRecords).set({ version: 3 }).where(eq(bodyRecords.ownerId, owner));
    // The dialog named version 3; meanwhile it was deleted and a new record (version 1) entered.
    expect((await remove(owner, "2026-06-01", 3)).status).toBe(204);
    await insertRecord(owner, "2026-06-01", 75);
    const res = await remove(owner, "2026-06-01", 3);
    expect(res.status).toBe(409);
    expect(await rowsOf(owner)).toMatchObject([{ weightKg: 75, version: 1 }]);
  });

  it.each([NO_BODY, {}, null, 0, 1.5, "1", 2 ** 31])("refuses a missing or malformed version (%s) with 422", async (version) => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    expect((await remove(owner, "2026-06-01", version)).status).toBe(422);
    expect(await rowsOf(owner)).toHaveLength(1);
  });

  it("is removed with its owner (ON DELETE CASCADE)", async () => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    await db.delete(users).where(eq(users.id, owner));
    expect(await rowsOf(owner)).toEqual([]);
  });
});

describe("GET /body-records — the record list", () => {
  freezeClock();

  it("lists the caller's records newest first with the owner's today, and pages with before/limit", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    const other = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    await insertRecord(owner, "2026-06-03", 69, 18);
    await insertRecord(owner, "2026-06-02", 69.5);
    await insertRecord(other, "2026-06-04", 80);

    const all = await list(owner);
    expect(all.status).toBe(200);
    expect(all.json).toEqual({
      today: "2026-06-11",
      hasMore: false,
      items: [
        { date: "2026-06-03", weightKg: 69, bodyFatPercent: 18, version: 1 },
        { date: "2026-06-02", weightKg: 69.5, bodyFatPercent: null, version: 1 },
        { date: "2026-06-01", weightKg: 70, bodyFatPercent: null, version: 1 },
      ],
    });

    const first = await list(owner, "?limit=2");
    expect(first.json).toMatchObject({ hasMore: true, items: [{ date: "2026-06-03" }, { date: "2026-06-02" }] });
    const next = await list(owner, "?limit=2&before=2026-06-02");
    expect(next.json).toMatchObject({ hasMore: false, items: [{ date: "2026-06-01" }] });
  });

  it("is empty for a user without records", async () => {
    const owner = await ownerIn("UTC");
    expect((await list(owner)).json).toEqual({ today: "2026-06-10", hasMore: false, items: [] });
  });

  it.each(["?limit=0", "?limit=201", "?limit=1.5", "?before=2026-13-01"])("refuses %s with 422", async (query) => {
    const owner = await ownerIn("UTC");
    expect((await list(owner, query)).status).toBe(422);
  });
});

describe("GET /body-records/trend — 推移と開始値・最新値・変化量 (spec 8.2)", () => {
  freezeClock();

  it("returns the period's days oldest first, and start/latest/change of weight and 体脂肪率", async () => {
    const owner = await ownerIn("UTC");
    const other = await ownerIn("UTC");
    await insertRecord(owner, "2026-04-30", 90, 30); // before the period
    await insertRecord(owner, "2026-05-01", 70.1); // first weight, no body fat
    await insertRecord(owner, "2026-05-03", 69.9, 20.4); // first body fat
    await insertRecord(owner, "2026-05-10", 70.3, 19.5);
    await insertRecord(owner, "2026-05-20", 69.4); // latest weight, no body fat
    await insertRecord(owner, "2026-05-21", 50, 10); // after the period
    await insertRecord(other, "2026-05-02", 100, 40);

    const res = await trend(owner, "?from=2026-05-01&to=2026-05-20");
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      from: "2026-05-01",
      to: "2026-05-20",
      points: [
        { date: "2026-05-01", weightKg: 70.1, bodyFatPercent: null },
        { date: "2026-05-03", weightKg: 69.9, bodyFatPercent: 20.4 },
        { date: "2026-05-10", weightKg: 70.3, bodyFatPercent: 19.5 },
        { date: "2026-05-20", weightKg: 69.4, bodyFatPercent: null },
      ],
      weight: { start: { date: "2026-05-01", value: 70.1 }, latest: { date: "2026-05-20", value: 69.4 }, change: -0.7 },
      bodyFat: { start: { date: "2026-05-03", value: 20.4 }, latest: { date: "2026-05-10", value: 19.5 }, change: -0.9 },
    });
  });

  it("has null summaries for a period without values, and a zero change for a single day", async () => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-05-05", 70);
    const empty = await trend(owner, "?from=2026-01-01&to=2026-01-31");
    expect(empty.json).toMatchObject({ points: [], weight: null, bodyFat: null });
    const single = await trend(owner, "?from=2026-05-01&to=2026-05-31");
    expect(single.json).toMatchObject({
      weight: { start: { date: "2026-05-05", value: 70 }, latest: { date: "2026-05-05", value: 70 }, change: 0 },
      bodyFat: null,
    });
  });

  it("defaults to the 30 days ending today in the owner's time zone", async () => {
    const owner = await ownerIn("Asia/Tokyo");
    await insertRecord(owner, "2026-05-12", 71); // 06-11 - 30 days: outside
    await insertRecord(owner, "2026-05-13", 70); // first day of the default period
    await insertRecord(owner, "2026-06-11", 69); // Tokyo's today
    const res = await trend(owner);
    expect(res.json).toMatchObject({
      from: "2026-05-13",
      to: "2026-06-11",
      points: [{ date: "2026-05-13" }, { date: "2026-06-11" }],
    });
  });

  it("accepts a 3660-day period and refuses a longer one or from after to", async () => {
    const owner = await ownerIn("UTC");
    expect((await trend(owner, "?from=2016-01-01&to=2026-01-07")).status).toBe(200);
    expect((await trend(owner, "?from=2016-01-01&to=2026-01-08")).status).toBe(422);
    expect((await trend(owner, "?from=2026-05-02&to=2026-05-01")).status).toBe(422);
    expect((await trend(owner, "?from=2026-02-30")).status).toBe(422);
    expect((await trend(owner, "?to=0100-01-01")).status).toBe(422);
  });
});

describe("database constraint", () => {
  it("still keeps one record per owner and date", async () => {
    const owner = await ownerIn("UTC");
    await insertRecord(owner, "2026-06-01", 70);
    await expect(insertRecord(owner, "2026-06-01", 71)).rejects.toThrow();
    const rows = await db.select().from(bodyRecords).where(and(eq(bodyRecords.ownerId, owner), eq(bodyRecords.localDate, "2026-06-01")));
    expect(rows).toHaveLength(1);
  });
});
