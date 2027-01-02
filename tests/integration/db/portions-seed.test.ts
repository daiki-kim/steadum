import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { foodServings } from "@/server/db/schema";
import { catalogId, defaultSeedData, mextSlug, runSeed } from "@/server/db/seed";
import { mextPortions } from "@/server/db/seed-data/mext-portions";
import { foodRoutes } from "@/server/foods";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { createTestDatabase, type TestDatabase } from "../../support/test-database";
import { call, createOwner, testAuth } from "../http/support";

/**
 * FOOD-14 (DESIGN-8 3.1, 3.4): the seed writes the drafted natural portions of
 * the table foods as their conversion candidates, every one an estimate, and
 * the API says so on each candidate, so the screens can mark it with 「約」.
 */

const db = getTestDb();
const foodApi = foodRoutes(testAuth);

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

const STRAWBERRY = catalogId("food", mextSlug("07012")); // いちご(生): 1粒 15 g
const servingsOf = (foodId: string) =>
  db
    .select({ label: foodServings.label, labelEn: foodServings.labelEn, quantity: foodServings.quantity, provenance: foodServings.provenance })
    .from(foodServings)
    .where(eq(foodServings.foodId, foodId))
    .orderBy(foodServings.position);

function get(owner: string, id: string) {
  return call(foodApi.get, `/api/v1/foods/${id}`, { owner, params: { id } });
}

describe("natural portions in the common catalog (FOOD-14)", () => {
  it("are every drafted portion, as an estimate candidate of its table food", async () => {
    expect(await servingsOf(STRAWBERRY)).toEqual([{ label: "1粒", labelEn: "1 strawberry", quantity: 15, provenance: "estimate" }]);
    const common = await db.select({ foodId: foodServings.foodId }).from(foodServings).where(isNull(foodServings.ownerId));
    for (const entry of mextPortions.foods) {
      expect(common.filter((row) => row.foodId === catalogId("food", mextSlug(entry.ref))).length, entry.ref).toBe(entry.portions.length);
    }
  });

  it("leave a seed twin with the seed's own portions", async () => {
    expect(await servingsOf(catalogId("food", "rice-cooked"))).toEqual([{ label: "茶碗1杯", labelEn: "1 bowl", quantity: 150, provenance: "estimate" }]);
  });

  it("reach the API with their provenance: estimate on a common food, user on an own one", async () => {
    const owner = await createOwner();
    const res = await get(owner, STRAWBERRY);
    expect(res.status).toBe(200);
    expect((res.json as unknown as { servings: unknown[] }).servings).toEqual([
      { id: catalogId("food-serving", `${mextSlug("07012")}:0`), kind: "serving", label: "1粒", labelEn: "1 strawberry", quantity: 15, provenance: "estimate" },
    ]);
    const created = await call(foodApi.create, "/api/v1/foods", {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { name: "自作いちご", baseUnit: "g", calories: 31, proteinG: 0.9, fatG: 0.1, carbG: 8.5, servings: [{ kind: "package", label: "1パック", quantity: 250 }] },
    });
    expect(created.status).toBe(201);
    expect((created.json as unknown as { servings: { provenance: string }[] }).servings.map((serving) => serving.provenance)).toEqual(["user"]);
  });
});

describe("reseeding the portions (FOOD-14)", () => {
  let dedicated: TestDatabase;

  beforeAll(async () => {
    dedicated = await createTestDatabase();
  });

  afterAll(async () => {
    await dedicated?.drop();
  });

  async function servingsIn(foodId: string) {
    const sql = postgres(dedicated.url, { max: 1, onnotice: () => undefined });
    try {
      return await drizzle(sql, { schema })
        .select({ label: foodServings.label, quantity: foodServings.quantity })
        .from(foodServings)
        .where(and(eq(foodServings.foodId, foodId), isNull(foodServings.ownerId)))
        .orderBy(foodServings.position);
    } finally {
      await sql.end();
    }
  }

  const withPortions = (ref: string, portions: (typeof mextPortions.foods)[number]["portions"] | null) => ({
    ...defaultSeedData,
    portions: {
      ...mextPortions,
      foods: mextPortions.foods.flatMap((entry) => (entry.ref !== ref ? [entry] : portions === null ? [] : [{ ref, portions }])),
    },
  });

  it("updates a corrected portion in place, drops a removed one and brings it back when it returns", async () => {
    const honey = catalogId("food", mextSlug("03022")); // はちみつ: 大さじ1 21 g, 小さじ1 7 g
    expect(await servingsIn(honey)).toEqual([
      { label: "大さじ1", quantity: 21 },
      { label: "小さじ1", quantity: 7 },
    ]);
    await runSeed(dedicated.url, withPortions("03022", [{ kind: "serving", label: "大さじ1", labelEn: "1 tbsp", grams: 20 }]));
    expect(await servingsIn(honey)).toEqual([{ label: "大さじ1", quantity: 20 }]);
    await runSeed(dedicated.url, withPortions("03022", null));
    expect(await servingsIn(honey)).toEqual([]);
    await runSeed(dedicated.url, defaultSeedData);
    expect(await servingsIn(honey)).toEqual([
      { label: "大さじ1", quantity: 21 },
      { label: "小さじ1", quantity: 7 },
    ]);
  });

  it("stops before writing anything when a portion names a seed twin or an unknown 食品番号", async () => {
    const twin = { ...defaultSeedData, portions: { ...mextPortions, foods: [...mextPortions.foods, { ref: "01088", portions: [{ kind: "serving" as const, label: "1杯", labelEn: "1 bowl", grams: 150 }] }] } };
    await expect(runSeed(dedicated.url, twin)).rejects.toThrow("食品番号 01088 is a seed twin");
    const unknown = { ...defaultSeedData, portions: { ...mextPortions, foods: [{ ref: "99999", portions: [{ kind: "serving" as const, label: "1個", labelEn: "1 piece", grams: 10 }] }] } };
    await expect(runSeed(dedicated.url, unknown)).rejects.toThrow("食品番号 99999 is not in the MEXT data");
    expect(await servingsIn(catalogId("food", mextSlug("03022")))).toHaveLength(2);
  });
});
