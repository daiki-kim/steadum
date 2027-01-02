import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { foodEntries, foods, nutritionTargets, profiles, users } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { MEALS as DB_MEALS } from "@/server/db/tables/enums";
import { foodRoutes } from "@/server/foods";
import { createFoodEntry, mealRoutes, updateFoodEntry } from "@/server/meals";
import { MEALS } from "@/shared/nutrition";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { expectConstraintViolation } from "../db/fixtures";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = mealRoutes(testAuth);
const foodApi = foodRoutes(testAuth);
const ENTRIES = "/api/v1/food-entries";
const DAYS = "/api/v1/food-days";

const RICE = catalogId("food", "rice-cooked"); // 156 kcal, P 2.5, F 0.3, C 37.1, sugar 35.6, fiber 1.5, salt 0
const ONIGIRI = catalogId("food", "onigiri-salmon"); // sugar and fiber missing

const NOT_FOUND = { error: { code: "not_found", message: "Resource not found." } };

const OWN = { calories: 200, proteinG: 20, fatG: 10, carbG: 5, sugarG: 1, fiberG: null, saltG: 0.5 };

type Entry = Record<string, unknown> & { id: string; version: number; basis: Record<string, number | null> };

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

function key() {
  return crypto.randomUUID();
}

async function ownerIn(timezone: string): Promise<string> {
  const owner = await createOwner();
  await db.insert(profiles).values({ ownerId: owner, timezone });
  return owner;
}

async function ownFood(owner: string, values: Record<string, unknown> = {}) {
  const res = await call(foodApi.create, "/api/v1/foods", {
    method: "POST",
    owner,
    key: key(),
    body: { name: `自作-${crypto.randomUUID().slice(0, 8)}`, baseUnit: "g", ...OWN, ...values },
  });
  expect(res.status).toBe(201);
  return res.json as unknown as { id: string; name: string; version: number };
}

function create(owner: string, body: unknown, idempotencyKey = key()) {
  return call(routes.create, ENTRIES, { method: "POST", owner, key: idempotencyKey, body });
}

/** Logs an entry and returns it as the other answers show it (without the create's own `firstOfKind`, MOTION-3). */
async function log(owner: string, body: Record<string, unknown>): Promise<Entry> {
  const res = await create(owner, { localDate: "2026-06-01", meal: "lunch", quantity: 100, ...body });
  expect(res.status).toBe(201);
  const { firstOfKind, ...entry } = res.json as unknown as Entry & { firstOfKind: boolean };
  expect(typeof firstOfKind).toBe("boolean");
  return entry;
}

function patch(owner: string, id: string, body: unknown) {
  return call(routes.update, `${ENTRIES}/${id}`, { method: "PATCH", owner, key: key(), params: { id }, body });
}

function remove(owner: string, id: string, version: unknown) {
  const body = version === null ? {} : { version };
  return call(routes.remove, `${ENTRIES}/${id}`, { method: "DELETE", owner, key: key(), params: { id }, body });
}

function day(owner: string, date: string) {
  return call(routes.day, `${DAYS}/${date}`, { owner, params: { date } });
}

async function storedEntry(id: string) {
  const [row] = await db.select().from(foodEntries).where(eq(foodEntries.id, id));
  return row;
}

describe("vocabulary", () => {
  it("shares the meal slots with the food_entries.meal CHECK", () => {
    expect([...MEALS]).toEqual([...DB_MEALS]);
  });
});

describe("POST /api/v1/food-entries", () => {
  it("snapshots the name, unit, quantity, the 7 nutrients for the quantity and the per-100 basis", async () => {
    const owner = await createOwner();
    const res = await create(owner, { foodId: RICE, localDate: "2026-06-01", meal: "breakfast", quantity: 150 });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({
      id: expect.any(String),
      localDate: "2026-06-01",
      meal: "breakfast",
      foodId: RICE,
      name: "ごはん(精白米)",
      nameEn: "Cooked white rice",
      unit: "g",
      quantity: 150,
      calories: 234,
      proteinG: 3.75,
      fatG: 0.45,
      carbG: 55.65,
      sugarG: 53.4,
      fiberG: 2.25,
      saltG: 0,
      basis: { calories: 156, proteinG: 2.5, fatG: 0.3, carbG: 37.1, sugarG: 35.6, fiberG: 1.5, saltG: 0 },
      sources: { calories: "table", proteinG: "table", fatG: "table", carbG: "table", sugarG: "derived", fiberG: "table", saltG: "table" },
      // Typed, not taken from an estimated portion (FOOD-14).
      portionEstimate: false,
      // A table food's values are no estimate (FOOD-16).
      estimateSnapshot: false,
      version: 1,
      // The owner's first food entry (MOTION-3).
      firstOfKind: true,
    });
    const row = await storedEntry((res.json as unknown as Entry).id);
    expect(row).toMatchObject({
      ownerId: owner,
      nameSnapshot: "ごはん(精白米)",
      unitSnapshot: "g",
      quantity: 150,
      calories: 234,
      basisCarbG: 37.1,
    });
  });

  it("keeps a missing nutrient missing (NULL), not 0", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: ONIGIRI, quantity: 110 });
    expect(entry).toMatchObject({ calories: 192.5, sugarG: null, fiberG: null, saltG: 1.1 });
    expect(entry.basis).toMatchObject({ sugarG: null, fiberG: null });
    const row = await storedEntry(entry.id);
    expect(row).toMatchObject({ sugarG: null, fiberG: null, basisSugarG: null, basisFiberG: null });
  });

  it("logs the owner's own food (archived too) with its unit", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner, { baseUnit: "ml" });
    const archived = await ownFood(owner);
    await call(foodApi.update, `/api/v1/foods/${archived.id}`, {
      method: "PATCH",
      owner,
      key: key(),
      params: { id: archived.id },
      body: { version: archived.version, archived: true },
    });

    const entry = await log(owner, { foodId: food.id, quantity: 250 });
    expect(entry).toMatchObject({ foodId: food.id, name: food.name, nameEn: null, unit: "ml", calories: 500, fiberG: null });
    expect((await create(owner, { foodId: archived.id, localDate: "2026-06-01", meal: "snack", quantity: 1 })).status).toBe(201);
  });

  it("refuses another owner's food with the same 404 as an unknown id", async () => {
    const owner = await createOwner();
    const theirs = await ownFood(await createOwner());
    for (const foodId of [theirs.id, crypto.randomUUID()]) {
      const res = await create(owner, { foodId, localDate: "2026-06-01", meal: "lunch", quantity: 100 });
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(await db.select().from(foodEntries).where(eq(foodEntries.ownerId, owner))).toEqual([]);
  });

  it.each([
    ["zero", 0],
    ["negative", -1],
    ["a string", "100"],
    ["more than 3 decimals", 1.0001],
    ["an exponent form", 1e-7],
    ["above the maximum", 100_000.001],
    ["missing", null],
  ])("refuses a quantity that is %s with 422", async (_label, quantity) => {
    const owner = await createOwner();
    const res = await create(owner, { foodId: RICE, localDate: "2026-06-01", meal: "lunch", quantity });
    expect(res.status).toBe(422);
    expect(res.json?.error.fields).toHaveProperty("quantity");
  });

  it("accepts the smallest and largest quantities", async () => {
    const owner = await createOwner();
    expect(await log(owner, { foodId: RICE, quantity: 0.001 })).toMatchObject({ quantity: 0.001, calories: 0 });
    expect(await log(owner, { foodId: RICE, quantity: 100_000 })).toMatchObject({ quantity: 100_000, calories: 156_000 });
  });

  it.each([
    ["an unknown meal", { meal: "brunch" }, "meal"],
    ["an impossible date", { localDate: "2026-02-30" }, "localDate"],
    ["a date in another form", { localDate: "2026/06/01" }, "localDate"],
    ["a malformed food id", { foodId: "rice" }, "foodId"],
    ["an unknown key", { calories: 999 }, ""],
  ])("refuses %s with 422", async (_label, change, field) => {
    const owner = await createOwner();
    const res = await create(owner, { foodId: RICE, localDate: "2026-06-01", meal: "lunch", quantity: 100, ...change });
    expect(res.status).toBe(422);
    if (field) expect(res.json?.error.fields).toHaveProperty(field);
  });

  describe("dates in the owner's time zone", () => {
    freezeClock();

    it("accepts today and past days, refuses days after today (Asia/Tokyo is already 06-11)", async () => {
      const owner = await ownerIn("Asia/Tokyo");
      for (const localDate of ["2026-06-11", "2026-06-10", "2020-01-01"]) {
        expect((await create(owner, { foodId: RICE, localDate, meal: "dinner", quantity: 100 })).status).toBe(201);
      }
      const res = await create(owner, { foodId: RICE, localDate: "2026-06-12", meal: "dinner", quantity: 100 });
      expect(res.status).toBe(422);
      expect(res.json?.error).toMatchObject({ code: "future_date", fields: { localDate: expect.any(String) } });
    });

    it("uses the owner's zone, not UTC (06-11 is still the future in UTC)", async () => {
      const owner = await ownerIn("UTC");
      expect((await create(owner, { foodId: RICE, localDate: "2026-06-10", meal: "dinner", quantity: 100 })).status).toBe(201);
      expect((await create(owner, { foodId: RICE, localDate: "2026-06-11", meal: "dinner", quantity: 100 })).status).toBe(422);
    });
  });

  it("creates one entry when the same request is resent with the same key", async () => {
    const owner = await createOwner();
    const body = { foodId: RICE, localDate: "2026-06-01", meal: "lunch", quantity: 100 };
    const idempotencyKey = key();
    const first = await create(owner, body, idempotencyKey);
    const second = await create(owner, body, idempotencyKey);
    expect(second.status).toBe(201);
    expect(second.json).toEqual(first.json);
    expect(await db.select().from(foodEntries).where(eq(foodEntries.ownerId, owner))).toHaveLength(1);
  });
});

describe("PATCH /api/v1/food-entries/[id]", () => {
  it("recalculates all 7 nutrients from the stored basis when the quantity changes", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE, quantity: 100 });
    const res = await patch(owner, entry.id, { version: entry.version, quantity: 150 });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      id: entry.id,
      quantity: 150,
      calories: 234,
      proteinG: 3.75,
      fatG: 0.45,
      carbG: 55.65,
      sugarG: 53.4,
      fiberG: 2.25,
      saltG: 0,
      basis: entry.basis,
      version: 2,
    });
  });

  it("moves an entry to another meal and to a past day, keeping what is not sent", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: ONIGIRI, quantity: 110, meal: "lunch" });
    const moved = await patch(owner, entry.id, { version: 1, meal: "snack" });
    expect(moved.json).toMatchObject({ meal: "snack", localDate: "2026-06-01", quantity: 110, calories: 192.5, sugarG: null, version: 2 });
    const redated = await patch(owner, entry.id, { version: 2, localDate: "2026-05-31" });
    expect(redated.json).toMatchObject({ meal: "snack", localDate: "2026-05-31", quantity: 110, version: 3 });
  });

  it("answers a version-only body with the entry unchanged (version not bumped)", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });
    const res = await patch(owner, entry.id, { version: 1 });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(entry);
    expect((await patch(owner, entry.id, { version: 7 })).status).toBe(409);
  });

  it("refuses a stale version with 409 carrying the current entry and writes nothing", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });
    await patch(owner, entry.id, { version: 1, quantity: 200 });
    const res = await patch(owner, entry.id, { version: 1, quantity: 300 });
    expect(res.status).toBe(409);
    expect(res.json?.error).toMatchObject({ code: "version_conflict", current: { id: entry.id, quantity: 200, version: 2 } });
    expect(await storedEntry(entry.id)).toMatchObject({ quantity: 200, version: 2 });
  });

  it("refuses another owner's entry with the same 404 as an unknown id, and leaves it alone", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const theirs = await log(other, { foodId: RICE });
    for (const id of [theirs.id, crypto.randomUUID(), "not-a-uuid"]) {
      const res = await patch(owner, id, { version: 1, quantity: 50 });
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(await storedEntry(theirs.id)).toMatchObject({ quantity: 100, version: 1 });
  });

  it("refuses a zero quantity, a null and an unknown key with 422", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });
    for (const body of [{ quantity: 0 }, { quantity: null }, { meal: null }, { calories: 1 }, { foodId: ONIGIRI }]) {
      expect((await patch(owner, entry.id, { version: 1, ...body })).status).toBe(422);
    }
    expect(await storedEntry(entry.id)).toMatchObject({ quantity: 100, version: 1 });
  });

  describe("dates in the owner's time zone", () => {
    freezeClock();

    it("refuses moving an entry to a day after today", async () => {
      const owner = await ownerIn("Asia/Tokyo");
      const entry = await log(owner, { foodId: RICE });
      const res = await patch(owner, entry.id, { version: 1, localDate: "2026-06-12" });
      expect(res.status).toBe(422);
      expect(res.json?.error.code).toBe("future_date");
      expect((await patch(owner, entry.id, { version: 1, localDate: "2026-06-11" })).status).toBe(200);
    });

    it("still corrects the quantity and meal of an entry that a time zone change left in the future", async () => {
      const owner = await ownerIn("UTC");
      const [row] = await db
        .insert(foodEntries)
        .values({ ownerId: owner, localDate: "2026-06-11", meal: "lunch", foodId: RICE, nameSnapshot: "ごはん", unitSnapshot: "g", quantity: 100, calories: 156, basisCalories: 156 })
        .returning();
      // The screen resends every field it shows, the stored day included.
      const res = await patch(owner, row!.id, { version: 1, quantity: 50, meal: "dinner", localDate: "2026-06-11" });
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({ localDate: "2026-06-11", meal: "dinner", quantity: 50, calories: 78 });
      expect((await patch(owner, row!.id, { version: 2, localDate: "2026-06-12" })).status).toBe(422);
    });
  });
});

describe("updateFoodEntry under concurrency", () => {
  it("a correction that waited on another one re-checks the version against the committed row (409, no lost update)", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let updated!: () => void;
    const firstUpdated = new Promise<void>((resolve) => (updated = resolve));
    const tx1 = db.transaction(async (tx) => {
      await updateFoodEntry(tx, owner, entry.id, { version: 1, quantity: 200 });
      updated();
      await held;
    });
    await firstUpdated;

    let pid!: (n: number) => void;
    const pidKnown = new Promise<number>((resolve) => (pid = resolve));
    const tx2 = db
      .transaction(async (tx) => {
        const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
        pid(row!.pid);
        return updateFoodEntry(tx, owner, entry.id, { version: 1, quantity: 300 });
      })
      .then(
        () => "updated",
        (error: unknown) => error,
      );
    const backend = await pidKnown;
    let blocked = false;
    for (let i = 0; i < 200 && !blocked; i++) {
      const rows = await db.execute<{ wait_event_type: string | null }>(
        sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${backend}`,
      );
      blocked = rows[0]?.wait_event_type === "Lock";
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked).toBe(true);
    release();
    await tx1;
    expect(await tx2).toMatchObject({ status: 409, code: "version_conflict", current: { quantity: 200, version: 2 } });
    expect(await storedEntry(entry.id)).toMatchObject({ quantity: 200, calories: 312, version: 2 });
  });
});

describe("DELETE /api/v1/food-entries/[id]", () => {
  it("deletes the owner's entry at the confirmed version", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });
    const res = await remove(owner, entry.id, entry.version);
    expect(res.status).toBe(204);
    expect(await storedEntry(entry.id)).toBeUndefined();
    expect((await remove(owner, entry.id, entry.version)).json).toEqual(NOT_FOUND);
  });

  it("refuses a stale version with 409 carrying the current entry, and keeps the row", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });
    // Corrected in another tab after the user saw version 1.
    await patch(owner, entry.id, { version: 1, quantity: 250 });
    const res = await remove(owner, entry.id, 1);
    expect(res.status).toBe(409);
    expect(res.json?.error).toMatchObject({ code: "version_conflict", current: { id: entry.id, quantity: 250, version: 2 } });
    expect(await storedEntry(entry.id)).toMatchObject({ quantity: 250, version: 2 });
  });

  it.each([
    ["missing", null],
    ["not a whole number", 1.5],
    ["zero", 0],
    ["a string", "1"],
  ])("refuses a version that is %s with 422, and keeps the row", async (_label, version) => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });
    const res = await remove(owner, entry.id, version);
    expect(res.status).toBe(422);
    expect(await storedEntry(entry.id)).toBeDefined();
  });

  it("refuses another owner's entry with the same 404 as an unknown id even at its version, and leaves it alone", async () => {
    const owner = await createOwner();
    const theirs = await log(await createOwner(), { foodId: RICE });
    for (const id of [theirs.id, crypto.randomUUID(), "not-a-uuid"]) {
      const res = await remove(owner, id, theirs.version);
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(await storedEntry(theirs.id)).toBeDefined();
  });
});

describe("GET /api/v1/food-days/[date]", () => {
  it("groups the day's entries by meal in slot order, with per-meal and day totals and the target in force", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    await db.insert(nutritionTargets).values([
      { ownerId: owner, effectiveFrom: "2026-05-01", calories: 2000, proteinG: 120, fatG: 60, carbG: 250 },
      { ownerId: owner, effectiveFrom: "2026-06-02", calories: 1800, proteinG: 130, fatG: 50, carbG: 200 },
      { ownerId: other, effectiveFrom: "2026-05-15", calories: 3000, proteinG: 200, fatG: 90, carbG: 400 },
    ]);
    const dinner = await log(owner, { foodId: RICE, meal: "dinner", quantity: 200 });
    const lunch1 = await log(owner, { foodId: RICE, meal: "lunch", quantity: 100 });
    const lunch2 = await log(owner, { foodId: ONIGIRI, meal: "lunch", quantity: 100 });
    await log(owner, { foodId: RICE, meal: "lunch", localDate: "2026-06-02" });
    await log(other, { foodId: RICE, meal: "lunch" });

    const res = await day(owner, "2026-06-01");
    expect(res.status).toBe(200);
    const body = res.json as unknown as {
      date: string;
      meals: { meal: string; entries: Entry[]; totals: Record<string, unknown> }[];
      totals: Record<string, unknown>;
      target: unknown;
    };
    expect(body.date).toBe("2026-06-01");
    expect(body.meals.map((m) => [m.meal, m.entries.map((e) => e.id)])).toEqual([
      ["breakfast", []],
      ["lunch", [lunch1.id, lunch2.id]],
      ["dinner", [dinner.id]],
      ["snack", []],
    ]);
    expect(body.meals[1]!.entries[0]).toEqual(lunch1);
    expect(body.meals[1]!.totals).toMatchObject({
      calories: { value: 331, complete: true },
      sugarG: { value: 35.6, complete: false },
    });
    expect(body.meals[0]!.totals).toMatchObject({ calories: { value: 0, complete: true } });
    expect(body.totals).toEqual({
      calories: { value: 643, complete: true },
      proteinG: { value: 11.5, complete: true },
      fatG: { value: 2.5, complete: true },
      carbG: { value: 147.3, complete: true },
      sugarG: { value: 106.8, complete: false },
      fiberG: { value: 4.5, complete: false },
      saltG: { value: 1, complete: true },
    });
    expect(body.target).toMatchObject({ effectiveFrom: "2026-05-01", calories: 2000, proteinG: 120, fatG: 60, carbG: 250 });
    expect((await day(owner, "2026-06-02")).json).toMatchObject({ target: { effectiveFrom: "2026-06-02", calories: 1800 } });
  });

  it("orders entries in one meal by when they were logged, not by id", async () => {
    const owner = await createOwner();
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await log(owner, { foodId: RICE, meal: "snack", quantity: i + 1 })).id);
    const body = (await day(owner, "2026-06-01")).json as unknown as { meals: { entries: Entry[] }[] };
    expect(body.meals[3]!.entries.map((e) => e.id)).toEqual(ids);
  });

  it("keeps the logging order of entries written in one transaction (a menu expansion)", async () => {
    const owner = await createOwner();
    const ids = await db.transaction(async (tx) => {
      const out: string[] = [];
      for (let i = 0; i < 8; i++) {
        out.push((await createFoodEntry(tx, owner, { foodId: RICE, localDate: "2026-06-01", meal: "dinner", quantity: i + 1 })).id);
      }
      return out;
    });
    const body = (await day(owner, "2026-06-01")).json as unknown as { meals: { entries: Entry[] }[] };
    expect(body.meals[2]!.entries.map((e) => e.id)).toEqual(ids);
  });

  it("answers an empty day with empty meals, zero complete totals and no target", async () => {
    const owner = await createOwner();
    const res = await day(owner, "2026-06-01");
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      meals: MEALS.map((meal) => ({ meal, entries: [] })),
      totals: { calories: { value: 0, complete: true }, sugarG: { value: 0, complete: true } },
      target: null,
    });
  });

  it("answers a malformed or impossible date with 404", async () => {
    const owner = await createOwner();
    for (const date of ["2026-02-30", "today", "2026-6-1"]) {
      const res = await day(owner, date);
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
  });
});

describe("snapshots (spec 7.4, 17.2)", () => {
  it("keeps past entries and their totals unchanged after the food is edited and archived", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner);
    const entry = await log(owner, { foodId: food.id, quantity: 50 });
    const before = (await day(owner, "2026-06-01")).json;

    const edited = await call(foodApi.update, `/api/v1/foods/${food.id}`, {
      method: "PATCH",
      owner,
      key: key(),
      params: { id: food.id },
      body: { version: food.version, name: "改名した食品", calories: 900, proteinG: 90, sugarG: null, fiberG: 3 },
    });
    expect(edited.status).toBe(200);
    const archived = await call(foodApi.update, `/api/v1/foods/${food.id}`, {
      method: "PATCH",
      owner,
      key: key(),
      params: { id: food.id },
      body: { version: (edited.json as unknown as { version: number }).version, archived: true },
    });
    expect(archived.status).toBe(200);

    const after = (await day(owner, "2026-06-01")).json;
    expect(after).toEqual(before);
    expect(after).toMatchObject({ totals: { calories: { value: 100, complete: true }, fiberG: { value: null, complete: false } } });

    // A later correction uses the basis from logging time, not the edited food.
    const corrected = await patch(owner, entry.id, { version: entry.version, quantity: 100 });
    expect(corrected.json).toMatchObject({ name: food.name, calories: 200, proteinG: 20, sugarG: 1, fiberG: null, basis: entry.basis });
  });

  it("keeps the entry unchanged when the food row is rewritten directly", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner);
    const entry = await log(owner, { foodId: food.id, quantity: 100 });
    await db.update(foods).set({ calories: 1, name: "x" }).where(eq(foods.id, food.id));
    const body = (await day(owner, "2026-06-01")).json as unknown as { meals: { entries: Entry[] }[] };
    expect(body.meals[1]!.entries[0]).toEqual(entry);
  });

  it("reads the food under a share lock: a logging that races a food edit waits and snapshots the committed values", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner);

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let edited!: () => void;
    const editDone = new Promise<void>((resolve) => (edited = resolve));
    const tx1 = db.transaction(async (tx) => {
      await tx.update(foods).set({ calories: 300, name: "編集後" }).where(eq(foods.id, food.id));
      edited();
      await held;
    });
    await editDone;

    let pid!: (n: number) => void;
    const pidKnown = new Promise<number>((resolve) => (pid = resolve));
    const tx2 = db.transaction(async (tx) => {
      const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      pid(row!.pid);
      return createFoodEntry(tx, owner, { foodId: food.id, localDate: "2026-06-01", meal: "lunch", quantity: 100 });
    });
    const backend = await pidKnown;
    let blocked = false;
    for (let i = 0; i < 200 && !blocked; i++) {
      const rows = await db.execute<{ wait_event_type: string | null }>(
        sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${backend}`,
      );
      blocked = rows[0]?.wait_event_type === "Lock";
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked).toBe(true);
    release();
    await tx1;
    const entry = await tx2;
    expect(entry).toMatchObject({ name: "編集後", calories: 300, basis: { calories: 300 } });
  });
});

describe("value sources (FOOD-15)", () => {
  const TABLE_RICE = { calories: "table", proteinG: "table", fatG: "table", carbG: "table", sugarG: "derived", fiberG: "table", saltG: "table" };

  it("copies the food's value sources onto the entry: a table food's, with its derived sugar", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE, quantity: 150 });
    expect(entry.sources).toEqual(TABLE_RICE);
    const [row] = await db.select().from(foodEntries).where(eq(foodEntries.id, entry.id));
    expect(row).toMatchObject({ caloriesSrc: "table", sugarSrc: "derived", saltSrc: "table" });
  });

  it("keeps no source beside a missing value, and user on an own food's values", async () => {
    const owner = await createOwner();
    expect((await log(owner, { foodId: ONIGIRI })).sources).toEqual({
      calories: "typical",
      proteinG: "typical",
      fatG: "typical",
      carbG: "typical",
      sugarG: null,
      fiberG: null,
      saltG: "typical",
    });
    const food = await ownFood(owner);
    expect((await log(owner, { foodId: food.id })).sources).toEqual({ calories: "user", proteinG: "user", fatG: "user", carbG: "user", sugarG: "user", fiberG: null, saltG: "user" });
  });

  it("keeps the snapshot's sources through a quantity correction and after the food's sources change", async () => {
    const owner = await createOwner();
    const food = await ownFood(owner);
    const entry = await log(owner, { foodId: food.id });
    // The food loses its sugar after logging: the entry keeps what it was logged with.
    await db.update(foods).set({ sugarG: null, sugarSrc: null }).where(eq(foods.id, food.id));
    const res = await patch(owner, entry.id, { version: entry.version, quantity: 250 });
    expect(res.status).toBe(200);
    expect((res.json as unknown as Entry).sources).toEqual(entry.sources);
    const day = await call(routes.day, `${DAYS}/2026-06-01`, { owner, params: { date: "2026-06-01" } });
    const listed = (day.json as unknown as { meals: { entries: Entry[] }[] }).meals.flatMap((meal) => meal.entries);
    expect(listed.find((e) => e.id === entry.id)!.sources).toEqual(entry.sources);
  });

  it("answers an entry logged before FOOD-15 (no sources recorded) with every source null", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: RICE });
    await db
      .update(foodEntries)
      .set({ caloriesSrc: null, proteinSrc: null, fatSrc: null, carbSrc: null, sugarSrc: null, fiberSrc: null, saltSrc: null })
      .where(eq(foodEntries.id, entry.id));
    const day = await call(routes.day, `${DAYS}/2026-06-01`, { owner, params: { date: "2026-06-01" } });
    const listed = (day.json as unknown as { meals: { entries: Entry[] }[] }).meals.flatMap((meal) => meal.entries);
    expect(listed.find((e) => e.id === entry.id)!.sources).toEqual({ calories: null, proteinG: null, fatG: null, carbG: null, sugarG: null, fiberG: null, saltG: null });
  });

  it("refuses a source beside a missing value, and an unknown source (CHECK)", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: ONIGIRI });
    // Only sugar changes: its value is missing, so a source beside it is refused.
    await expectConstraintViolation(() => db.update(foodEntries).set({ sugarSrc: "typical" }).where(eq(foodEntries.id, entry.id)), "food_entry_sugar_src_has_value", "23514");
    await expectConstraintViolation(
      () => db.execute(sql`UPDATE food_entries SET calories_src = 'guess' WHERE id = ${entry.id}`),
      "food_entry_calories_src_valid",
      "23514",
    );
    // A value without a source stays allowed (entries logged before FOOD-15).
    await db.update(foodEntries).set({ saltSrc: null }).where(eq(foodEntries.id, entry.id));
  });
});

describe("withdrawal", () => {
  it("deleting the user removes their entries and nobody else's", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const mine = await log(owner, { foodId: RICE });
    const theirs = await log(other, { foodId: RICE });
    await db.delete(users).where(eq(users.id, owner));
    expect(await storedEntry(mine.id)).toBeUndefined();
    expect(await db.select().from(foodEntries).where(and(eq(foodEntries.id, theirs.id), eq(foodEntries.ownerId, other)))).toHaveLength(1);
  });
});
