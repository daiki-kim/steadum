import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { foodEntries } from "@/server/db/schema";
import { catalogId, mextSlug, portionServingId } from "@/server/db/seed";
import { foodRoutes } from "@/server/foods";
import { mealRoutes } from "@/server/meals";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * FOOD-14 (DESIGN-8 4, 3.4): an amount taken from an estimated portion is an
 * estimate too, so the entry keeps that as a snapshot (`portionEstimate`) and
 * the day screen shows 「約」 before its grams. The client names the candidate
 * it used (`servingId`); the server decides from the candidate row, never
 * from the client.
 */

const db = getTestDb();
const routes = mealRoutes(testAuth);
const foodApi = foodRoutes(testAuth);
const ENTRIES = "/api/v1/food-entries";

const NOT_FOUND = { error: { code: "not_found", message: "Resource not found." } };

const STRAWBERRY = catalogId("food", mextSlug("07012"));
const STRAWBERRY_PIECE = portionServingId("07012", "1粒"); // 15 g, estimate
const HONEY = catalogId("food", mextSlug("03022"));
const HONEY_TBSP = portionServingId("03022", "大さじ1"); // 21 g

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

const key = () => crypto.randomUUID();

function create(owner: string, body: Record<string, unknown>) {
  return call(routes.create, ENTRIES, { method: "POST", owner, key: key(), body: { localDate: "2026-06-01", meal: "lunch", ...body } });
}

function patch(owner: string, id: string, body: unknown) {
  return call(routes.update, `${ENTRIES}/${id}`, { method: "PATCH", owner, key: key(), params: { id }, body });
}

type Entry = { id: string; version: number; quantity: number; portionEstimate: boolean };

async function log(owner: string, body: Record<string, unknown>): Promise<Entry> {
  const res = await create(owner, body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as unknown as Entry;
}

/** An own food with one candidate of the user's own (`user`, never an estimate). */
async function ownFoodWithServing(owner: string) {
  const res = await call(foodApi.create, "/api/v1/foods", {
    method: "POST",
    owner,
    key: key(),
    body: { name: `自作-${key().slice(0, 8)}`, baseUnit: "g", calories: 300, proteinG: 10, fatG: 10, carbG: 40, servings: [{ kind: "package", label: "1袋", quantity: 60 }] },
  });
  expect(res.status).toBe(201);
  const food = res.json as unknown as { id: string; servings: { id: string }[] };
  return { foodId: food.id, servingId: food.servings[0]!.id };
}

async function stored(id: string) {
  const [row] = await db.select({ portionEstimate: foodEntries.portionEstimate }).from(foodEntries).where(eq(foodEntries.id, id));
  return row!.portionEstimate;
}

describe("POST /api/v1/food-entries with the candidate used (FOOD-14)", () => {
  it("marks an entry logged from an estimated portion at its grams, and stores the mark", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: STRAWBERRY, quantity: 15, servingId: STRAWBERRY_PIECE });
    expect(entry.portionEstimate).toBe(true);
    expect(await stored(entry.id)).toBe(true);
  });

  it("does not mark an amount typed by hand, an adjusted portion, or the user's own candidate", async () => {
    const owner = await createOwner();
    expect((await log(owner, { foodId: STRAWBERRY, quantity: 15 })).portionEstimate).toBe(false);
    // The portion was chosen, then the amount changed: the user stated the grams.
    expect((await log(owner, { foodId: STRAWBERRY, quantity: 16, servingId: STRAWBERRY_PIECE })).portionEstimate).toBe(false);
    const own = await ownFoodWithServing(owner);
    const mine = await log(owner, { foodId: own.foodId, quantity: 60, servingId: own.servingId });
    expect(mine.portionEstimate).toBe(false);
    expect(await stored(mine.id)).toBe(false);
  });

  it("logs unmarked when the candidate is not one of the food's (gone before an offline add was sent, another food's or another user's), and keeps the 404 of a foreign food", async () => {
    const owner = await createOwner();
    const other = await ownFoodWithServing(await createOwner());
    // The candidate only decides 約: a missing one never fails the log, and the answer says nothing about the id.
    for (const servingId of [HONEY_TBSP, other.servingId, key()]) {
      const res = await create(owner, { foodId: STRAWBERRY, quantity: 15, servingId });
      expect(res.status, servingId).toBe(201);
      expect((res.json as unknown as Entry).portionEstimate).toBe(false);
      expect(await stored((res.json as unknown as Entry).id)).toBe(false);
    }
    const foreignFood = await create(owner, { foodId: other.foodId, quantity: 60, servingId: other.servingId });
    expect(foreignFood.status).toBe(404);
    expect(foreignFood.json).toEqual(NOT_FOUND);
    expect((await create(owner, { foodId: STRAWBERRY, quantity: 15, servingId: "pack" })).status).toBe(422);
  });
});

describe("PATCH /api/v1/food-entries/[id] and the portion mark (FOOD-14)", () => {
  it("keeps the mark on a correction that leaves the amount, and recomputes it with a new amount", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: HONEY, quantity: 21, servingId: HONEY_TBSP });
    expect(entry.portionEstimate).toBe(true);
    const moved = await patch(owner, entry.id, { version: entry.version, meal: "dinner" });
    expect(moved.status).toBe(200);
    expect((moved.json as unknown as Entry).portionEstimate).toBe(true);
    const typed = await patch(owner, entry.id, { version: entry.version + 1, quantity: 30 });
    expect(typed.status).toBe(200);
    expect((typed.json as unknown as Entry).portionEstimate).toBe(false);
    expect(await stored(entry.id)).toBe(false);
    const again = await patch(owner, entry.id, { version: entry.version + 2, quantity: 21, servingId: HONEY_TBSP });
    expect(again.status).toBe(200);
    expect((again.json as unknown as Entry).portionEstimate).toBe(true);
  });

  it("takes a candidate only with an amount, and marks only one of the entry's food", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: HONEY, quantity: 21 });
    const alone = await patch(owner, entry.id, { version: entry.version, servingId: HONEY_TBSP });
    expect(alone.status).toBe(422);
    // Another food's candidate (or one deleted since) is no estimate of this entry: the amount is saved, unmarked.
    const foreign = await patch(owner, entry.id, { version: entry.version, quantity: 15, servingId: STRAWBERRY_PIECE });
    expect(foreign.status).toBe(200);
    expect((foreign.json as unknown as Entry).portionEstimate).toBe(false);
    expect(await stored(entry.id)).toBe(false);
  });
});
