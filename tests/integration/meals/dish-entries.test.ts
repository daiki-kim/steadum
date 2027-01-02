import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { foodEntries } from "@/server/db/schema";
import { catalogId, dishServingId, mextSlug } from "@/server/db/seed";
import { foodRoutes } from "@/server/foods";
import { mealRoutes } from "@/server/meals";
import { menuRoutes } from "@/server/menus";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * FOOD-16 (DESIGN-8 3.2): a recipe dish's values are Steadum's estimate, so an
 * entry logged from one keeps that as a snapshot (`estimateSnapshot`) and the
 * day screen shows 「目安」; a dish's page lists what it is made of.
 */

const db = getTestDb();
const routes = mealRoutes(testAuth);
const foodApi = foodRoutes(testAuth);
const menuApi = menuRoutes(testAuth);
const ENTRIES = "/api/v1/food-entries";

const CURRY_RICE = catalogId("food", "dish-curry-rice"); // 1皿 450 g: 250 g ごはん + 200 g ビーフカレー
const RICE = catalogId("food", "rice-cooked");
const BEEF_CURRY = catalogId("food", mextSlug("18001"));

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

type Entry = { id: string; version: number; quantity: number; calories: number | null; estimateSnapshot: boolean; portionEstimate: boolean; sources: Record<string, string | null> };

async function log(owner: string, body: Record<string, unknown>): Promise<Entry> {
  const res = await call(routes.create, ENTRIES, { method: "POST", owner, key: key(), body: { localDate: "2026-06-01", meal: "lunch", ...body } });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as unknown as Entry;
}

async function stored(id: string) {
  const [row] = await db.select({ estimateSnapshot: foodEntries.estimateSnapshot }).from(foodEntries).where(eq(foodEntries.id, id));
  return row!.estimateSnapshot;
}

describe("entries of a recipe dish (FOOD-16)", () => {
  it("are marked as estimates when logged from a dish, with its recipe values, and stored so", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: CURRY_RICE, quantity: 450, servingId: dishServingId("dish-curry-rice", "1皿") });
    // 139.56 kcal per 100 g × 4.5 = 628.02
    expect(entry).toMatchObject({ quantity: 450, calories: 628.02, estimateSnapshot: true, portionEstimate: true });
    expect(entry.sources.calories).toBe("recipe");
    expect(await stored(entry.id)).toBe(true);
    // Any amount of a dish is an estimate: the values are, whatever the grams.
    expect((await log(owner, { foodId: CURRY_RICE, quantity: 300 })).estimateSnapshot).toBe(true);
  });

  it("are not marked when logged from a table food, a typical food or an own food", async () => {
    const owner = await createOwner();
    expect((await log(owner, { foodId: RICE, quantity: 150 })).estimateSnapshot).toBe(false);
    expect((await log(owner, { foodId: catalogId("food", "onigiri-salmon"), quantity: 110 })).estimateSnapshot).toBe(false);
    const own = await call(foodApi.create, "/api/v1/foods", {
      method: "POST",
      owner,
      key: key(),
      body: { name: `自作カレー-${key().slice(0, 8)}`, baseUnit: "g", calories: 150, proteinG: 3, fatG: 5, carbG: 20 },
    });
    expect(own.status).toBe(201);
    expect((await log(owner, { foodId: (own.json as unknown as { id: string }).id, quantity: 300 })).estimateSnapshot).toBe(false);
  });

  it("keep the mark through a correction of the amount, day or meal (a snapshot)", async () => {
    const owner = await createOwner();
    const entry = await log(owner, { foodId: CURRY_RICE, quantity: 450 });
    const res = await call(routes.update, `${ENTRIES}/${entry.id}`, { method: "PATCH", owner, key: key(), params: { id: entry.id }, body: { version: entry.version, quantity: 200, meal: "dinner" } });
    expect(res.status).toBe(200);
    expect((res.json as unknown as Entry).estimateSnapshot).toBe(true);
    expect(await stored(entry.id)).toBe(true);
  });

  it("are marked when a menu holding the dish is logged, and only on the dish's entry", async () => {
    const owner = await createOwner();
    const menu = await call(menuApi.create, "/api/v1/custom-menus", {
      method: "POST",
      owner,
      key: key(),
      body: { name: "カレーの日", items: [{ foodId: CURRY_RICE, quantity: 450 }, { foodId: RICE, quantity: 50 }] },
    });
    expect(menu.status).toBe(201);
    const id = (menu.json as unknown as { id: string }).id;
    const res = await call(menuApi.expand, `/api/v1/custom-menus/${id}/food-entries`, { method: "POST", owner, key: key(), params: { id }, body: { localDate: "2026-06-02", meal: "dinner" } });
    expect(res.status).toBe(201);
    expect((res.json as unknown as { entries: Entry[] }).entries.map((entry) => entry.estimateSnapshot)).toEqual([true, false]);
  });

  it("show in the day with the mark", async () => {
    const owner = await createOwner();
    await log(owner, { foodId: CURRY_RICE, quantity: 450, localDate: "2026-06-03" });
    const day = await call(routes.day, "/api/v1/food-days/2026-06-03", { owner, params: { date: "2026-06-03" } });
    const lunch = (day.json as unknown as { meals: { meal: string; entries: Entry[] }[] }).meals.find((meal) => meal.meal === "lunch")!;
    expect(lunch.entries.map((entry) => entry.estimateSnapshot)).toEqual([true]);
  });
});

describe("GET /api/v1/foods/[id] of a recipe dish (FOOD-16)", () => {
  it("lists its components in order with their names and grams, beside the recipe values", async () => {
    const owner = await createOwner();
    const res = await call(foodApi.get, `/api/v1/foods/${CURRY_RICE}`, { owner, params: { id: CURRY_RICE } });
    expect(res.status).toBe(200);
    const food = res.json as unknown as { origin: string; calories: number; components: unknown; servings: { label: string; quantity: number; provenance: string }[] };
    expect(food.origin).toBe("recipe");
    expect(food.calories).toBe(139.56);
    expect(food.components).toEqual([
      { foodId: RICE, name: "ごはん(精白米)", nameEn: "Cooked white rice", grams: 250 },
      { foodId: BEEF_CURRY, name: "ビーフカレー", nameEn: expect.any(String), grams: 200 },
    ]);
    expect(food.servings).toEqual([expect.objectContaining({ label: "1皿", quantity: 450, provenance: "estimate" })]);
  });

  it("gives other foods no components", async () => {
    const owner = await createOwner();
    const res = await call(foodApi.get, `/api/v1/foods/${RICE}`, { owner, params: { id: RICE } });
    expect((res.json as unknown as { components: unknown }).components).toEqual([]);
  });
});
