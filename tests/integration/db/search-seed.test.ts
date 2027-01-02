import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "@/server/db/schema";
import { foodSearchTerms, foods } from "@/server/db/schema";
import { catalogId, catalogSearchTermRows, mextSlug, runSeed } from "@/server/db/seed";
import { mextNames } from "@/server/db/seed-data/mext-names";
import { normalizeSearch, searchParts, spellSearch } from "@/shared/search";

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
        // Searched without the ［水稲めし］ group header (FOOD-13), stored as the table has it.
        { kind: "official", term: "こめ　［水稲めし］　精白米　うるち米", normalized: "こめ精白米うるち米" },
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

describe("search terms as spelled and without group headers (FOOD-13)", () => {
  it("store each term's spelled form, its long-vowel marks kept", async () => {
    const rows = await db.select({ term: foodSearchTerms.term, kind: foodSearchTerms.kind, spelled: foodSearchTerms.spelled }).from(foodSearchTerms);
    expect(rows.filter((row) => row.spelled === "")).toEqual([]);
    for (const row of rows.filter((row) => row.kind !== "official")) expect(row.spelled, row.term).toBe(spellSearch(row.term));
    expect(rows).toContainEqual({ term: "カレー", kind: "alias", spelled: "かれー" });
  });

  it("store each term's parts (FOOD-19): where a substring match may start", async () => {
    const rows = await db.select({ term: foodSearchTerms.term, kind: foodSearchTerms.kind, parts: foodSearchTerms.parts }).from(foodSearchTerms);
    for (const row of rows.filter((row) => row.kind !== "official")) expect(row.parts, row.term).toEqual(searchParts(row.term));
    // The official name without its group headers, as it is searched.
    const official = rows.find((row) => row.kind === "official" && row.term === "こめ　［水稲めし］　精白米　うるち米")!;
    expect(official.parts).toEqual(searchParts("こめ 精白米 うるち米"));
    expect(rows.find((row) => row.term === "ポテトチップス(うすしお)")!.parts).toContain("しお ");
  });

  it("search no dairy row by its ＜牛乳及び乳製品＞ header", async () => {
    const headed = await db
      .select({ term: foodSearchTerms.term })
      .from(foodSearchTerms)
      .where(and(eq(foodSearchTerms.kind, "official"), sql`starts_with(${foodSearchTerms.normalized}, ${normalizeSearch("牛乳及び乳製品")})`));
    expect(headed).toEqual([]);
  });

  it("give イクラ and すじこ no 「さけ」 term: 「さけ（標準和名）」 names the fish, not its roe", async () => {
    for (const ref of ["10140", "10141"]) {
      const terms = await termsOf(catalogId("food", mextSlug(ref)));
      expect(terms.map((term) => term.normalized), ref).not.toContain("さけ");
    }
    // The fish itself (10134, the seed's salmon twin) keeps it.
    expect((await termsOf(catalogId("food", "salmon"))).map((term) => term.normalized)).toContain("さけ");
  });

  it("give a typical food its everyday words (TYPICAL_TERMS)", async () => {
    expect(await termsOf(catalogId("food", "milk"))).toEqual(
      expect.arrayContaining([
        { kind: "alias", term: "牛乳", normalized: "牛乳" },
        { kind: "en", term: "milk", normalized: "milk" },
      ]),
    );
  });
});

describe("planner statistics after the seed (FOOD-13)", () => {
  let fresh: TestDatabase;

  beforeAll(async () => {
    // Migrated, not seeded: the seed below is the first write, as on a container's first start.
    fresh = await createTestDatabase({ afterMigrate: async () => undefined });
  });

  afterAll(async () => {
    await fresh?.drop();
  });

  it("analyzes the catalog tables it wrote, so the search is not planned for an empty catalog", async () => {
    const sqlClient = postgres(fresh.url, { max: 1, onnotice: () => undefined });
    const TABLES = ["food_search_terms", "food_servings", "food_sources", "foods"];
    const analyzed = () => sqlClient<{ relname: string; last_analyze: Date | null }[]>`
      SELECT relname, last_analyze FROM pg_stat_user_tables WHERE relname IN ${sqlClient(TABLES)} ORDER BY relname`;
    try {
      const started = new Date();
      expect((await analyzed()).map((row) => row.last_analyze)).toEqual([null, null, null, null]);
      await runSeed(fresh.url);
      const after = await analyzed();
      expect(after.map((row) => row.relname)).toEqual(TABLES);
      for (const row of after) {
        expect(row.last_analyze, row.relname).not.toBeNull();
        expect(row.last_analyze!.getTime(), row.relname).toBeGreaterThanOrEqual(started.getTime() - 1000);
      }
    } finally {
      await sqlClient.end();
    }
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
