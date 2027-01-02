import { and, count, eq, getTableColumns, getTableName, isNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import {
  bodyRecords,
  exercises,
  exportExcludedTables,
  foodEntries,
  foods,
  newsReadStates,
  nutritionTargets,
  ownedTables,
  profiles,
} from "@/server/db/schema";
import { sessionAuth } from "@/server/auth";
import { createSession as createAuthSession } from "@/server/auth/session";
import { EXPORT_SCHEMA_VERSION, exportedTables, exportRoutes } from "@/server/export";

import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestEmail } from "../../support/db";
import { createSession, createSessionExercise, createUserWithEverything } from "../db/fixtures";
import { callAuth } from "../auth/support";
import { call, testAuth } from "../http/support";

const db = getTestDb();
const routes = exportRoutes(testAuth);
const PATH = "/api/v1/account/export";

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

type ExportJson = Record<string, unknown> & { schemaVersion: number; exportedAt: string };

async function exportOf(owner: string) {
  const response = await call(routes.GET, PATH, { method: "GET", owner });
  expect(response.status, response.text).toBe(200);
  return { response, data: JSON.parse(response.text) as ExportJson };
}

/** Every value of an `id` key anywhere in the document (rows are identified by their own `id`). */
function idsIn(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) idsIn(item, into);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "id" && typeof item === "string") into.add(item);
      else idsIn(item, into);
    }
  }
  return into;
}

/** The ids of `ownerId`'s rows in every owned table that has an `id` column, by table name. */
async function ownedIds(ownerId: string): Promise<Record<string, string[]>> {
  const result: Record<string, string[]> = {};
  for (const table of ownedTables) {
    const columns = getTableColumns(table) as Record<string, unknown>;
    if (!("id" in columns)) continue;
    const rows = (await db
      .select({ id: sql<string>`${columns.id}` })
      .from(table)
      .where(eq(table.ownerId, ownerId))) as { id: string }[];
    result[getTableName(table)] = rows.map((row) => row.id);
  }
  return result;
}

describe("the export covers every owned table (spec 12.2, 17.4)", () => {
  it("lists each owned table as exported or excluded with a reason, never both and never neither", () => {
    const exported = new Set<string>(exportedTables.map((table) => getTableName(table)));
    const excluded = new Set<string>(exportExcludedTables.map((entry) => getTableName(entry.table)));
    for (const entry of exportExcludedTables) expect(entry.reason.trim().length).toBeGreaterThan(0);

    const unaccounted = ownedTables.map((table) => getTableName(table)).filter((name) => !exported.has(name) && !excluded.has(name));
    expect(unaccounted).toEqual([]);
    expect([...exported].filter((name) => excluded.has(name))).toEqual([]);
    // Nothing outside ownedTables sneaks in as "exported" either.
    const owned = new Set<string>(ownedTables.map((table) => getTableName(table)));
    expect([...exported].filter((name) => !owned.has(name))).toEqual([]);
  });

  it("contains every row the user owns in each exported table, and no row of anyone else", async () => {
    const me = await createUserWithEverything(db);
    const other = await createUserWithEverything(db);
    // The intro's answer (ONB-3) is part of the onboarding row.
    await db.execute(sql`UPDATE onboarding_states SET focus = 'both' WHERE owner_id = ${me.id}`);
    const excluded = new Set<string>(exportExcludedTables.map((entry) => getTableName(entry.table)));

    const mine = await ownedIds(me.id);
    // The fixture must put a row in every exported table, or this proves nothing for the ones it skips.
    for (const table of exportedTables) {
      const [row] = await db.select({ n: count() }).from(table).where(eq(table.ownerId, me.id));
      expect(row?.n, getTableName(table)).toBeGreaterThan(0);
    }

    const { response, data } = await exportOf(me.id);
    const ids = idsIn(data);
    for (const [table, rowIds] of Object.entries(mine)) {
      if (excluded.has(table)) continue;
      expect(rowIds.filter((id) => !ids.has(id)), `${table} rows missing from the export`).toEqual([]);
    }
    // The profile has no `id`: it is the owner's single row.
    expect(data.profile).toMatchObject({ heightCm: 172.5, activityFactor: 1.55 });
    expect(data.profile).not.toHaveProperty("displayName");
    // The onboarding state (ONB-2) is the owner's single row too.
    expect(data.onboarding).toMatchObject({ intro: "completed", dismissedHints: ["today", "meals"], focus: "both" });

    const theirs = Object.values(await ownedIds(other.id)).flat();
    expect(theirs.length).toBeGreaterThan(0);
    expect(theirs.filter((id) => response.text.includes(id))).toEqual([]);
    expect(response.text.includes(other.id)).toBe(false);
    // Excluded tables really are left out (session token hashes are credentials).
    expect(response.text).not.toContain("tokenHash");
    expect(response.text).not.toContain("POST /api/v1/food-entries");
    // owner_id is implied by the file and never repeated per row.
    expect(response.text).not.toContain("ownerId");
  });
});

describe("GET /api/v1/account/export", () => {
  it("carries the schema version, the export time and the user's sections", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T15:30:00.000Z"));
    const me = await createUserWithEverything(db);

    const { data } = await exportOf(me.id);

    // 7 since NEWS-1: the read state of the service news (`newsReadState`).
    expect(EXPORT_SCHEMA_VERSION).toBe(7);
    expect(data.schemaVersion).toBe(EXPORT_SCHEMA_VERSION);
    expect(data.exportedAt).toBe("2026-11-27T15:30:00.000Z");
    expect(Object.keys(data)).toEqual(
      expect.arrayContaining([
        "account",
        "profile",
        "onboarding",
        "exercises",
        "workoutTemplates",
        "workoutSessions",
        "foods",
        "foodEntries",
        "customMenus",
        "nutritionTargets",
        "bodyRecords",
        "bodyGoals",
        "newsReadState",
      ]),
    );
    // `testAuth` signs requests in without a session: there is no address to name (SEC-7).
    expect(data.account).toEqual({ email: null, createdAt: me.createdAt.toISOString() });
  });

  it("names the address of the session that asked for it (no email is kept on the user, SEC-7)", async () => {
    const me = await createUserWithEverything(db);
    const email = uniqueTestEmail("exporting-device");
    vi.stubEnv("STEADUM_ALLOWED_EMAILS", `${email},${me.email}`);
    const { token } = await db.transaction((tx) => createAuthSession(tx, me.id, email));
    const real = exportRoutes(sessionAuth);
    const response = await callAuth(real.GET, PATH, { method: "GET", session: token });
    expect(response.status, response.text).toBe(200);
    const data = JSON.parse(response.text) as ExportJson;
    expect(data.account).toEqual({ email, createdAt: me.createdAt.toISOString() });
    // The other device's address (the fixture's session) is not in the file.
    expect(response.text).not.toContain(me.email);
  });

  it("names the download with an ASCII RFC 6266 filename* in the profile's time zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 15:00Z is already the next day in Tokyo (UTC+9) but not in UTC.
    vi.setSystemTime(new Date("2026-11-27T15:00:00.000Z"));
    const tokyo = await createUserWithEverything(db);
    const utc = await createUserWithEverything(db);
    await db.update(profiles).set({ timezone: "UTC" }).where(eq(profiles.ownerId, utc.id));

    const { response } = await exportOf(tokyo.id);
    const header = response.headers.get("content-disposition") ?? "";
    expect(header).toBe(
      `attachment; filename="steadum-export-2026-11-28.json"; filename*=UTF-8''steadum-export-2026-11-28.json`,
    );
    expect(header).toMatch(/^[\x20-\x7e]+$/);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const { response: utcResponse } = await exportOf(utc.id);
    expect(utcResponse.headers.get("content-disposition")).toContain("filename*=UTF-8''steadum-export-2026-11-27.json");
  });

  it("keeps the snapshots of past records, not the current catalog values", async () => {
    const me = await createUserWithEverything(db);
    // Rename the own exercise and food after they were logged: history keeps the logged names.
    await db.update(exercises).set({ name: "改名した種目" }).where(eq(exercises.ownerId, me.id));
    await db.update(foods).set({ name: "改名した食品", calories: 999 }).where(eq(foods.ownerId, me.id));
    await db
      .update(foodEntries)
      .set({ basisCalories: 100, basisProteinG: 10, basisFatG: 5, basisCarbG: 3, portionEstimate: true })
      .where(eq(foodEntries.ownerId, me.id));

    const { data } = await exportOf(me.id);
    const sessions = data.workoutSessions as { exercises: { nameSnapshot: string; recordModeSnapshot: string; sets: { weightKg: number; reps: number }[] }[] }[];
    expect(sessions[0]?.exercises[0]).toMatchObject({ nameSnapshot: "自作ベンチ", recordModeSnapshot: "weighted" });
    expect(sessions[0]?.exercises[0]?.sets[0]).toMatchObject({ weightKg: 60, reps: 8, kind: "working" });

    const entries = data.foodEntries as Record<string, unknown>[];
    expect(entries[0]).toMatchObject({
      nameSnapshot: "自作食品",
      unitSnapshot: "g",
      quantity: 120,
      calories: 120,
      basisCalories: 100,
      localDate: "2026-11-01",
      meal: "breakfast",
      // Logged from an estimated portion (FOOD-14): the mark is part of the snapshot.
      portionEstimate: true,
    });

    const ownFoods = data.foods as { name: string; servings: { label: string; quantity: number }[] }[];
    expect(ownFoods[0]).toMatchObject({ name: "改名した食品", servings: [{ label: "1食", quantity: 120 }] });
    const menus = data.customMenus as { name: string; items: { quantity: number }[] }[];
    expect(menus[0]).toMatchObject({ name: "朝定食", items: [{ quantity: 100 }] });
    const templates = data.workoutTemplates as { name: string; exercises: { position: number }[] }[];
    expect(templates[0]).toMatchObject({ name: "Push day", exercises: [{ position: 0 }] });
  });

  it("leaves the shared catalog out, even when the user's records point at catalog rows", async () => {
    const me = await createUserWithEverything(db);
    const [catalogExercise] = await db.select().from(exercises).where(isNull(exercises.ownerId)).limit(1);
    const [catalogFood] = await db.select().from(foods).where(isNull(foods.ownerId)).limit(1);
    expect(catalogExercise && catalogFood).toBeTruthy();
    const session = await createSession(db, me.id, { status: "completed", endedAt: new Date() });
    await createSessionExercise(db, me.id, session.id, catalogExercise!.id);
    await db.insert(foodEntries).values({
      ownerId: me.id,
      foodId: catalogFood!.id,
      localDate: "2026-11-02",
      meal: "lunch",
      nameSnapshot: catalogFood!.name,
      unitSnapshot: catalogFood!.baseUnit,
      quantity: 50,
    });

    const { data } = await exportOf(me.id);
    const ids = idsIn(data);
    expect(ids.has(catalogExercise!.id)).toBe(false);
    expect(ids.has(catalogFood!.id)).toBe(false);
    // Only the user's own catalog rows are exported.
    const [ownExercises] = await db.select({ n: count() }).from(exercises).where(eq(exercises.ownerId, me.id));
    expect((data.exercises as unknown[]).length).toBe(ownExercises?.n);
    expect((data.foods as unknown[]).length).toBe(1);
    // The reference itself is kept, so a record says which catalog item it was.
    const refs = (data.workoutSessions as { exercises: { exerciseId: string | null }[] }[]).flatMap((s) => s.exercises.map((e) => e.exerciseId));
    expect(refs).toContain(catalogExercise!.id);
  });

  it("is 401 without a signed-in user", async () => {
    const response = await call(routes.GET, PATH, { method: "GET" });
    expect(response.status).toBe(401);
  });

  it("reads every table from one snapshot (repeatable read)", async () => {
    const me = await createUserWithEverything(db);
    const lockHolder = getTestDb();
    // Hold nutrition_targets so the export blocks after it has already read the earlier tables.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = lockHolder.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE nutrition_targets IN ACCESS EXCLUSIVE MODE`);
      locked();
      await released;
    });
    await lockTaken;

    const exporting = exportOf(me.id);
    try {
      // Wait until the export is waiting on the lock: its snapshot is taken by then. Other test
      // files may also wait on nutrition_targets, so the waiter must be the export's transaction:
      // the one that already holds the locks of the tables the export reads before it.
      let waiting = false;
      for (let i = 0; i < 300 && !waiting; i += 1) {
        const [row] = (await db.execute(sql`
          SELECT count(*)::int AS n FROM pg_locks waiter
          WHERE waiter.relation = 'nutrition_targets'::regclass AND NOT waiter.granted
            AND (
              SELECT count(DISTINCT held.relation) FROM pg_locks held
              WHERE held.pid = waiter.pid AND held.granted
                AND held.relation IN ('profiles'::regclass, 'workout_sets'::regclass, 'food_servings'::regclass, 'custom_menu_items'::regclass)
            ) = 4`)) as unknown as { n: number }[];
        waiting = (row?.n ?? 0) > 0;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting, "the export never reached nutrition_targets").toBe(true);
      // A body record committed after the export's snapshot, in a table it reads later.
      await db.insert(bodyRecords).values({ ownerId: me.id, localDate: "2026-11-20", weightKg: 69.5 });
    } finally {
      release();
      await holder;
    }

    const { data } = await exporting;
    const records = data.bodyRecords as { localDate: string }[];
    expect(records.map((record) => record.localDate)).toEqual(["2026-11-01"]);
    // The late row is in the database; only the export's snapshot predates it.
    const [stored] = await db
      .select({ n: count() })
      .from(bodyRecords)
      .where(and(eq(bodyRecords.ownerId, me.id), eq(bodyRecords.localDate, "2026-11-20")));
    expect(stored?.n).toBe(1);
  });
});

describe("nutrition targets in the export (DESIGN-7)", () => {
  it("carries each set's percents (null for a set saved in grams only) and keeps the schema version", async () => {
    const me = await createUserWithEverything(db);
    await db.insert(nutritionTargets).values({
      ownerId: me.id,
      effectiveFrom: "2026-11-20",
      calories: 2000,
      proteinG: 100,
      fatG: 56,
      carbG: 275,
      proteinPct: 20,
      fatPct: 25,
      carbPct: 55,
    });
    const { data } = await exportOf(me.id);
    // Adding keys keeps the version (service.ts rule); 7 is NEWS-1's.
    expect(data.schemaVersion).toBe(7);
    const sets = data.nutritionTargets as Record<string, unknown>[];
    expect(sets.map((set) => [set.effectiveFrom, set.proteinG, set.proteinPct, set.fatPct, set.carbPct])).toEqual([
      ["2026-11-01", 140, null, null, null],
      ["2026-11-20", 100, 20, 25, 55],
    ]);
  });
});

describe("session durations in the export (WK-6)", () => {
  it("carries each session's stored durationSeconds (null = not entered) under version 6", async () => {
    const me = await createUserWithEverything(db);
    const startedAt = new Date("2026-12-01T10:00:00Z");
    const endedAt = new Date("2026-12-01T10:01:00Z");
    const entered = await createSession(db, me.id, { status: "completed", startedAt, endedAt, durationSeconds: 2700 });
    const notEntered = await createSession(db, me.id, { status: "completed", startedAt, endedAt });
    const { data } = await exportOf(me.id);
    // durationSeconds arrived in version 6 (WK-6); later versions keep it (7 is NEWS-1's).
    expect(data.schemaVersion).toBe(EXPORT_SCHEMA_VERSION);
    expect(EXPORT_SCHEMA_VERSION).toBeGreaterThanOrEqual(6);
    const sessions = data.workoutSessions as { id: string; durationSeconds: unknown }[];
    expect(sessions.find((s) => s.id === entered.id)?.durationSeconds).toBe(2700);
    // The stored value, not the displayed one and not end − start (60 s).
    expect(sessions.find((s) => s.id === notEntered.id)).toHaveProperty("durationSeconds", null);
  });
});

describe("the news read state in the export (NEWS-1)", () => {
  it("carries newsReadState { seenAt } of the user only, and null without one", async () => {
    const me = await createUserWithEverything(db);
    const other = await createUserWithEverything(db);
    await db.update(newsReadStates).set({ seenAt: new Date("2026-12-24T09:00:00.000Z") }).where(eq(newsReadStates.ownerId, other.id));

    const { data } = await exportOf(me.id);
    expect(data.schemaVersion).toBe(7);
    expect(data.newsReadState).toEqual({ seenAt: "2026-11-02T00:00:00.000Z" });

    await db.delete(newsReadStates).where(eq(newsReadStates.ownerId, me.id));
    expect((await exportOf(me.id)).data.newsReadState).toBeNull();
  });
});
