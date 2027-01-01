import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "@/server/db/schema";
import { foodSearchTerms, foods } from "@/server/db/schema";
import { catalogId, catalogSearchTermRows, mextSlug, runSeed } from "@/server/db/seed";
import { mextNames } from "@/server/db/seed-data/mext-names";
import { normalizeSearch } from "@/shared/search";

import { closeTestDb, getTestDb } from "../../support/db";
import { createTestDatabase, type TestDatabase } from "../../support/test-database";
import { createFood, createUser } from "./fixtures";

/**
 * FOOD-12 (DESIGN-8 3.5): the seed writes each common food's search terms
 * (name, English name, the table's name, the names in its 別名), normalized,
 * and keeps them and the own foods' keys in step on every run.
 */

// The shared run database is seeded by global setup; read it, never write it.
const db = getTestDb();

afterAll(async () => {
  await closeTestDb();
});

const RICE = catalogId("food", "rice-cooked");
const DEKOPON = catalogId("food", mextSlug("07165"));

const termsOf = (foodId: string) =>
  db.select({ kind: foodSearchTerms.kind, term: foodSearchTerms.term, normalized: foodSearchTerms.normalized }).from(foodSearchTerms).where(eq(foodSearchTerms.foodId, foodId));

describe("common foods' search terms (FOOD-12)", () => {
  it("give a twin its name, English name, the table's name and its drafted aliases (FOOD-13), each normalized", async () => {
    expect(new Set(await termsOf(RICE))).toEqual(
      new Set([
        { kind: "name", term: "ごはん(精白米)", normalized: "ごはん精白米" },
        { kind: "en", term: "Cooked white rice", normalized: "cookedwhiterice" },
        { kind: "official", term: "こめ　［水稲めし］　精白米　うるち米", normalized: "こめ水稲めし精白米うるち米" },
        { kind: "alias", term: "ご飯", normalized: "ご飯" },
        { kind: "alias", term: "白米", normalized: "白米" },
        { kind: "alias", term: "ごはん", normalized: "ごはん" },
        { kind: "alias", term: "ライス", normalized: "らいす" },
        { kind: "en", term: "rice", normalized: "rice" },
        { kind: "en", term: "steamed rice", normalized: "steamedrice" },
      ]),
    );
  });

  it("give a table food its drafted reading (FOOD-13)", async () => {
    const entry = mextNames.foods.find((name) => name.ref === "12004")!;
    expect(entry.reading).toBe("けいらん");
    expect(await termsOf(catalogId("food", "egg"))).toContainEqual({ kind: "reading", term: "けいらん", normalized: "けいらん" });
  });

  it("give a table food the names in its 別名, without the note beside them", async () => {
    const terms = await termsOf(DEKOPON);
    expect(terms).toContainEqual({ kind: "official_alias", term: "デコポン", normalized: "でこぽん" });
    expect(terms.some((term) => term.term.includes("基準"))).toBe(false);
  });

  it("cover every common food by its name and no own food", async () => {
    const named = await db
      .select({ id: foods.id })
      .from(foods)
      .innerJoin(foodSearchTerms, and(eq(foodSearchTerms.foodId, foods.id), eq(foodSearchTerms.kind, "name")))
      .where(isNull(foods.ownerId));
    const common = await db.select({ id: foods.id }).from(foods).where(isNull(foods.ownerId));
    expect(named).toHaveLength(common.length);
    const ownTerms = await db.select({ id: foods.id }).from(foods).innerJoin(foodSearchTerms, eq(foodSearchTerms.foodId, foods.id)).where(isNotNull(foods.ownerId));
    expect(ownTerms).toEqual([]);
    expect(await db.$count(foodSearchTerms)).toBe(catalogSearchTermRows().length);
  });
});

describe("reseeding the search terms and keys (FOOD-12)", () => {
  let dedicated: TestDatabase;

  beforeAll(async () => {
    dedicated = await createTestDatabase();
  });

  afterAll(async () => {
    await dedicated?.drop();
  });

  async function withDb<T>(run: (own: ReturnType<typeof drizzle<typeof schema>>, sql: postgres.Sql) => Promise<T>): Promise<T> {
    const sql = postgres(dedicated.url, { max: 1, onnotice: () => undefined });
    try {
      return await run(drizzle(sql, { schema }), sql);
    } finally {
      await sql.end();
    }
  }

  it("rewrites no term and no own food when nothing changed (xmin stays)", async () => {
    await withDb(async (own, sql) => {
      const user = await createUser(own);
      await createFood(own, user.id, { name: "自作ブロッコリー" });
      const versions = () => sql<{ id: string; xmin: string }[]>`
        SELECT food_id::text || ' ' || normalized AS id, xmin::text FROM food_search_terms
        UNION ALL SELECT id::text, xmin::text FROM foods WHERE owner_id IS NOT NULL
        ORDER BY 1`;
      const before = await versions();
      expect(before.length).toBeGreaterThan(3000);
      await runSeed(dedicated.url);
      expect(await versions()).toEqual(before);
    });
  });

  it("restores a missing term, drops one the data does not give, and fixes a stale own key", async () => {
    await withDb(async (own) => {
      const user = await createUser(own);
      const food = await createFood(own, user.id, { name: "ﾌﾞﾛｯｺﾘｰ 自作" });
      await own.update(foods).set({ searchKey: "stale" }).where(eq(foods.id, food.id));
      await own.delete(foodSearchTerms).where(and(eq(foodSearchTerms.foodId, RICE), eq(foodSearchTerms.kind, "en")));
      await own.insert(foodSearchTerms).values({ foodId: RICE, term: "bogus", normalized: "bogus", kind: "alias" });

      await runSeed(dedicated.url);

      const terms = await own.select({ kind: foodSearchTerms.kind, normalized: foodSearchTerms.normalized }).from(foodSearchTerms).where(eq(foodSearchTerms.foodId, RICE));
      expect(terms).toContainEqual({ kind: "en", normalized: "cookedwhiterice" });
      expect(terms.map((term) => term.normalized)).not.toContain("bogus");
      const [after] = await own.select().from(foods).where(eq(foods.id, food.id));
      expect(after!.searchKey).toBe(normalizeSearch("ﾌﾞﾛｯｺﾘｰ 自作"));
      expect(after!.version).toBe(food.version);
    });
  });
});
