import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "@/server/db/schema";
import { foodEntries, foodSearchTerms, foodServings, foodSources, foods } from "@/server/db/schema";
import { catalogId, defaultSeedData, mextSlug, runSeed } from "@/server/db/seed";
import { catalogFoods } from "@/server/db/seed-data/foods";
import { mextData } from "@/server/db/seed-data/mext";
import { mextNames } from "@/server/db/seed-data/mext-names";
import { MEXT_TWINS } from "@/server/db/seed-data/twins";
import { normalizeSearch } from "@/shared/search";
import { closeTestDb, getTestDb } from "../../support/db";
import { createTestDatabase, type TestDatabase } from "../../support/test-database";
import { createUser } from "./fixtures";

/**
 * FOOD-11 (DESIGN-8 3.1): the seed writes the MEXT Standard Tables from the
 * committed data file as common foods of origin `table`, twins of the
 * hand-written seed foods in place, and the cited edition as a
 * `food_sources` row.
 */

// The shared run database is seeded by global setup; read it, never write it.
const db = getTestDb();

afterAll(async () => {
  await closeTestDb();
});

const SOURCE_ID = catalogId("food-source", "mext-2023");
const tableFoods = () => db.select().from(foods).where(and(isNull(foods.ownerId), eq(foods.origin, "table")));

describe("MEXT table foods in the common catalog (FOOD-11)", () => {
  it("are the 2,538 foods of the data file, one per 食品番号, each citing the 2023 edition", async () => {
    expect(mextData.foods).toHaveLength(2538);
    const rows = await tableFoods();
    expect(rows).toHaveLength(2538);
    expect(new Set(rows.map((row) => row.sourceRef))).toEqual(new Set(mextData.foods.map((food) => food.ref)));
    expect(rows.every((row) => row.sourceId === SOURCE_ID && row.archivedAt === null)).toBe(true);
  });

  it("carry the table's values, the table's source on each and derived on sugar", async () => {
    const byRef = new Map((await tableFoods()).map((row) => [row.sourceRef, row]));
    for (const food of mextData.foods) {
      const row = byRef.get(food.ref)!;
      const { calories, proteinG, fatG, carbG, sugarG, fiberG, saltG } = row;
      expect({ calories, proteinG, fatG, carbG, sugarG, fiberG, saltG }, food.ref).toEqual(food.nutrients);
      expect(row.officialName, food.ref).toBe(food.officialName);
      const src = (value: number | null, source: string) => (value === null ? null : source);
      expect(
        [row.caloriesSrc, row.proteinSrc, row.fatSrc, row.carbSrc, row.sugarSrc, row.fiberSrc, row.saltSrc],
        food.ref,
      ).toEqual([
        src(calories, "table"),
        src(proteinG, "table"),
        src(fatG, "table"),
        src(carbG, "table"),
        src(sugarG, "derived"),
        src(fiberG, "table"),
        src(saltG, "table"),
      ]);
    }
  });

  // The main table of 2026-03-27 already carries these corrections, so this pins the data, not the errata
  // logic; applying the errata is pinned by tests/unit/foods/import-mext.test.ts.
  it("holds the corrected values", async () => {
    const byRef = new Map((await tableFoods()).map((row) => [row.sourceRef, row]));
    // 正誤表 (2026-03-27): bacon kcal 244 → 241, ketchup 104 → 116, fried squid carbohydrate 1.1 → 12.2, frozen spinach 3.8 → 4.3.
    expect(byRef.get("11183")!.calories).toBe(241);
    expect(byRef.get("17036")!.calories).toBe(116);
    expect(byRef.get("10470")!.carbG).toBe(12.2);
    expect(byRef.get("06372")!.carbG).toBe(4.3);
    // 食品名: 半固形状 → 半固体状 (the mayonnaise twin keeps its seed name; the table name is its official name).
    expect(byRef.get("17042")!.officialName).toContain("半固体状");
    expect(byRef.get("17118")!.officialName).toContain("半固体状");
  });

  it("update each seed twin in place: same id and slug, table values, the seed's names, kind and portions", async () => {
    const twinSlugs = Object.keys(MEXT_TWINS);
    expect(twinSlugs.length).toBeGreaterThanOrEqual(40);
    const rows = await db.select().from(foods).where(and(isNull(foods.ownerId), inArray(foods.catalogSlug, twinSlugs)));
    expect(rows).toHaveLength(twinSlugs.length);
    for (const row of rows) {
      const seed = catalogFoods.find((food) => food.slug === row.catalogSlug)!;
      const ref = MEXT_TWINS[row.catalogSlug!]!;
      const table = mextData.foods.find((food) => food.ref === ref)!;
      expect(row.id, row.catalogSlug!).toBe(catalogId("food", row.catalogSlug!));
      expect([row.origin, row.sourceRef, row.name, row.nameEn, row.kind], row.catalogSlug!).toEqual([
        "table",
        ref,
        seed.name,
        seed.nameEn,
        seed.kind,
      ]);
      expect(row.calories, row.catalogSlug!).toBe(table.nutrients.calories);
    }
    // A twin's 食品番号 is not imported a second time.
    const doubles = await db
      .select()
      .from(foods)
      .where(inArray(foods.catalogSlug, Object.values(MEXT_TWINS).map(mextSlug)));
    expect(doubles).toEqual([]);
    const rice = await db.select().from(foodServings).where(eq(foodServings.foodId, catalogId("food", "rice-cooked")));
    expect(rice.map((serving) => serving.label)).toEqual(["茶碗1杯"]);
  });

  it("carry the drafted display names (FOOD-13), in g, group 18 as prepared products", async () => {
    const names = new Map(mextNames.foods.map((entry) => [entry.ref, entry]));
    const twinRefs = new Set(Object.values(MEXT_TWINS));
    const rows = await tableFoods();
    for (const row of rows.filter((candidate) => !twinRefs.has(candidate.sourceRef!))) {
      const entry = names.get(row.sourceRef!)!;
      expect([row.name, row.nameEn, row.searchKey], row.sourceRef!).toEqual([entry.name, entry.nameEn, normalizeSearch(entry.name)]);
    }
    const [amaranth] = await db.select().from(foods).where(eq(foods.catalogSlug, "mext-01001"));
    expect(amaranth).toMatchObject({ name: names.get("01001")!.name, officialName: "アマランサス　玄穀", baseUnit: "g", kind: "ingredient" });
    const group18 = new Set(mextData.foods.filter((food) => food.group === "18").map((food) => food.ref));
    expect(group18.size).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.kind, row.sourceRef!).toBe(group18.has(row.sourceRef!) ? "product" : "ingredient");
      expect(row.baseUnit).toBe("g");
    }
  });

  it("leave the seed foods without a twin as typical label values with no source", async () => {
    const typical = catalogFoods.filter((food) => MEXT_TWINS[food.slug] === undefined).map((food) => food.slug);
    const rows = await db.select().from(foods).where(and(isNull(foods.ownerId), inArray(foods.catalogSlug, typical)));
    expect(rows).toHaveLength(typical.length);
    for (const row of rows) {
      expect([row.origin, row.sourceId, row.sourceRef, row.officialName], row.catalogSlug!).toEqual(["typical", null, null, null]);
    }
  });

  it("cite the edition in food_sources with MEXT's title, the page and the retrieval date", async () => {
    const rows = await db.select().from(foodSources);
    expect(rows).toEqual([
      {
        id: SOURCE_ID,
        slug: "mext-2023",
        kind: "table",
        titleJa: "日本食品標準成分表（八訂）増補2023年",
        titleEn: "Standard Tables of Food Composition in Japan (8th rev., 2023 suppl.), MEXT",
        edition: "8th revision, 2023 supplement (data of 2026-03-27)",
        url: "https://www.mext.go.jp/a_menu/syokuhinseibun/mext_00001.html",
        retrievedOn: "2027-01-02",
      },
    ]);
  });
});

describe("reseeding the MEXT data (FOOD-11)", () => {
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

  it("rewrites no row when nothing changed (xmin stays)", async () => {
    const versions = (sql: postgres.Sql) => sql<{ t: string; id: string; xmin: string }[]>`
      SELECT 'foods' AS t, id::text, xmin::text FROM foods WHERE owner_id IS NULL
      UNION ALL SELECT 'food_sources', id::text, xmin::text FROM food_sources
      UNION ALL SELECT 'food_servings', id::text, xmin::text FROM food_servings WHERE owner_id IS NULL
      UNION ALL SELECT 'exercises', id::text, xmin::text FROM exercises WHERE owner_id IS NULL
      ORDER BY 1, 2`;
    await withDb(async (_own, sql) => {
      const before = await versions(sql);
      expect(before.length).toBeGreaterThan(2538);
      await runSeed(dedicated.url);
      expect(await versions(sql)).toEqual(before);
    });
  });

  it("renames a table food when its drafted name changes, and leaves past entries' snapshots alone", async () => {
    const id = catalogId("food", "mext-01002");
    await withDb(async (own) => {
      const user = await createUser(own);
      const [before] = await own.select().from(foods).where(eq(foods.id, id));
      const [entry] = await own
        .insert(foodEntries)
        .values({ ownerId: user.id, foodId: id, localDate: "2026-12-01", meal: "lunch", nameSnapshot: before!.name, nameEnSnapshot: before!.nameEn, unitSnapshot: "g", quantity: 50 })
        .returning();
      const renamed = {
        ...defaultSeedData,
        names: { ...mextNames, foods: mextNames.foods.map((name) => (name.ref === "01002" ? { ...name, name: "テスト改名の粟", nameEn: "Renamed millet" } : name)) },
      };
      await runSeed(dedicated.url, renamed);
      const [after] = await own.select().from(foods).where(eq(foods.id, id));
      expect([after!.name, after!.nameEn, after!.searchKey, after!.officialName]).toEqual(["テスト改名の粟", "Renamed millet", normalizeSearch("テスト改名の粟"), before!.officialName]);
      const terms = await own.select({ kind: foodSearchTerms.kind, term: foodSearchTerms.term }).from(foodSearchTerms).where(eq(foodSearchTerms.foodId, id));
      expect(terms).toEqual(expect.arrayContaining([{ kind: "name", term: "テスト改名の粟" }, { kind: "en", term: "Renamed millet" }]));
      expect(terms.map((term) => term.term)).not.toContain(before!.name);
      expect(terms.map((term) => term.term)).not.toContain(before!.nameEn);
      expect(await own.select().from(foodEntries).where(eq(foodEntries.id, entry!.id))).toEqual([entry]);

      await runSeed(dedicated.url, defaultSeedData);
      const [back] = await own.select().from(foods).where(eq(foods.id, id));
      expect([back!.name, back!.nameEn]).toEqual([before!.name, before!.nameEn]);
    });
  });

  it("stops before writing anything when a table food has no display name", async () => {
    const missing = { ...defaultSeedData, names: { ...mextNames, foods: mextNames.foods.filter((name) => name.ref !== "01002") } };
    await expect(runSeed(dedicated.url, missing)).rejects.toThrow("MEXT 食品番号 01002 has no display name");
  });

  it("archives a food the data file drops, keeps its entries, and restores it when it returns", async () => {
    const id = catalogId("food", "mext-01001");
    await withDb(async (own) => {
      const user = await createUser(own);
      const [entry] = await own
        .insert(foodEntries)
        .values({
          ownerId: user.id,
          foodId: id,
          localDate: "2026-12-01",
          meal: "lunch",
          nameSnapshot: "アマランサス 玄穀",
          unitSnapshot: "g",
          quantity: 50,
          calories: 171.5,
          basisCalories: 343,
        })
        .returning();
      const [before] = await own.select().from(foods).where(eq(foods.id, id));

      const dropped = { ...defaultSeedData, mext: { ...mextData, foods: mextData.foods.filter((food) => food.ref !== "01001") } };
      await runSeed(dedicated.url, dropped);

      const [archived] = await own.select().from(foods).where(eq(foods.id, id));
      expect(archived!.archivedAt).not.toBeNull();
      // Everything but the archive time (and its updated_at) is as before.
      expect({ ...archived!, archivedAt: null, updatedAt: before!.updatedAt }).toEqual(before);
      expect(await own.select().from(foodEntries).where(eq(foodEntries.id, entry!.id))).toEqual([entry]);
      // Only that food: nothing else in the catalog is archived.
      const archivedCommon = await own.select({ id: foods.id }).from(foods).where(and(isNull(foods.ownerId), isNotNull(foods.archivedAt)));
      expect(archivedCommon).toEqual([{ id }]);

      // Seeding the same data again keeps the first archive time.
      await runSeed(dedicated.url, dropped);
      const [still] = await own.select().from(foods).where(eq(foods.id, id));
      expect(still!.archivedAt).toEqual(archived!.archivedAt);

      await runSeed(dedicated.url, defaultSeedData);
      const [back] = await own.select().from(foods).where(eq(foods.id, id));
      expect(back!.archivedAt).toBeNull();
      expect(await own.select().from(foodEntries).where(eq(foodEntries.id, entry!.id))).toEqual([entry]);
    });
  });
});
