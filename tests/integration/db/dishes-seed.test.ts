import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "@/server/db/schema";
import { dishComponents, foodEntries, foodSearchTerms, foodServings, foods } from "@/server/db/schema";
import { catalogId, defaultSeedData, dishServingId, runSeed } from "@/server/db/seed";
import { dishesData } from "@/server/db/seed-data/dishes";
import { mextData } from "@/server/db/seed-data/mext";
import { normalizeSearch } from "@/shared/search";

import { closeTestDb, getTestDb } from "../../support/db";
import { createTestDatabase, type TestDatabase } from "../../support/test-database";
import { createUser } from "./fixtures";

/**
 * FOOD-16 (DESIGN-8 3.2): the seed writes each recipe dish of dishes.json as
 * a common food of origin `recipe`, its per-100 g values computed from its
 * components' rows, its recipe as `dish_components` rows, one estimate
 * portion and its search terms, and recomputes all of it on every run.
 */

// The shared run database is seeded by global setup; read it, never write it.
const db = getTestDb();

afterAll(async () => {
  await closeTestDb();
});

const CURRY_RICE = catalogId("food", "dish-curry-rice");
const TKG = catalogId("food", "dish-tamago-kake-gohan");
const HIYAYAKKO = catalogId("food", "dish-hiyayakko");
const MISO_SOUP_ABURAAGE = catalogId("food", "dish-miso-soup-daikon-aburaage");

const valuesOf = async (id: string, from = db) => {
  const [row] = await from
    .select({ calories: foods.calories, proteinG: foods.proteinG, fatG: foods.fatG, carbG: foods.carbG, sugarG: foods.sugarG, fiberG: foods.fiberG, saltG: foods.saltG })
    .from(foods)
    .where(eq(foods.id, id));
  return row;
};

describe("recipe dishes in the common catalog (FOOD-16)", () => {
  it("are the dishes of the data file, about 200, each a common recipe food citing no table row of its own", async () => {
    const rows = await db.select().from(foods).where(and(isNull(foods.ownerId), eq(foods.origin, "recipe")));
    expect(dishesData.dishes.length).toBeGreaterThanOrEqual(200);
    expect(new Set(rows.map((row) => row.catalogSlug))).toEqual(new Set(dishesData.dishes.map((dish) => dish.slug)));
    expect(rows.every((row) => row.kind === "product" && row.baseUnit === "g" && row.sourceRef === null && row.sourceId === null && row.archivedAt === null)).toBe(true);
  });

  it("hold per 100 g the sum of their components, as summed by hand for three dishes", async () => {
    // tests/unit/foods/dishes.test.ts shows each sum: カレーライス (250 g rice, 200 g beef curry, 450 g),
    // 卵かけごはん (150 g rice, 50 g egg, 5 g soy sauce, 205 g), 冷奴 (150 g silken tofu, 3 g green onion,
    // 2 g ginger, 0.5 g bonito flakes, 5 g soy sauce, 161 g: whole grams since FOOD-19).
    expect(await valuesOf(CURRY_RICE)).toEqual({ calories: 139.56, proteinG: 2.456, fatG: 4.167, carbG: 24.211, sugarG: 22.978, fiberG: 1.233, saltG: 0.756 });
    expect(await valuesOf(TKG)).toEqual({ calories: 150.63, proteinG: 4.993, fatG: 2.707, carbG: 27.437, sugarG: 26.339, fiberG: 1.098, saltG: 0.451 });
    expect(await valuesOf(HIYAYAKKO)).toEqual({ calories: 56.44, proteinG: 5.459, fatG: 3.28, carbG: 2.313, sugarG: 1.389, fiberG: 0.924, saltG: 0.454 });
    const [sources] = await db.select({ calories: foods.caloriesSrc, sugar: foods.sugarSrc, salt: foods.saltSrc }).from(foods).where(eq(foods.id, CURRY_RICE));
    expect(sources).toEqual({ calories: "recipe", sugar: "recipe", salt: "recipe" });
  });

  it("have no value a component lacks: 味噌汁(大根と油揚げ) has no 糖質, because 油揚げ has none", async () => {
    const aburaage = mextData.foods.find((food) => food.ref === "04040")!;
    expect(aburaage.nutrients.sugarG).toBeNull();
    const [row] = await db.select().from(foods).where(eq(foods.id, MISO_SOUP_ABURAAGE));
    expect(row!.sugarG).toBeNull();
    expect(row!.sugarSrc).toBeNull();
    expect(row!.calories).not.toBeNull();
    expect(row!.caloriesSrc).toBe("recipe");
  });

  it("keep their recipe as dish_components rows, every component an existing table food of the catalog", async () => {
    const rows = await db
      .select({ dish: dishComponents.dishFoodId, position: dishComponents.position, grams: dishComponents.grams, origin: foods.origin, slug: foods.catalogSlug, ownerId: foods.ownerId })
      .from(dishComponents)
      .innerJoin(foods, eq(foods.id, dishComponents.foodId))
      .orderBy(dishComponents.dishFoodId, dishComponents.position);
    expect(rows).toHaveLength(dishesData.dishes.reduce((sum, dish) => sum + dish.components.length, 0));
    expect(rows.every((row) => row.origin === "table" && row.ownerId === null)).toBe(true);
    expect(rows.filter((row) => row.dish === CURRY_RICE).map((row) => [row.slug, row.grams])).toEqual([
      ["rice-cooked", 250],
      ["mext-18001", 200],
    ]);
  });

  it("have one estimate portion at their cooked weight, and are found by name, reading, alias and English name", async () => {
    expect(await db.select({ id: foodServings.id, label: foodServings.label, quantity: foodServings.quantity, provenance: foodServings.provenance }).from(foodServings).where(eq(foodServings.foodId, CURRY_RICE))).toEqual([
      { id: dishServingId("dish-curry-rice", "1皿"), label: "1皿", quantity: 450, provenance: "estimate" },
    ]);
    const terms = await db.select({ kind: foodSearchTerms.kind, term: foodSearchTerms.term }).from(foodSearchTerms).where(eq(foodSearchTerms.foodId, catalogId("food", "dish-gyudon")));
    expect(terms).toEqual(
      expect.arrayContaining([
        { kind: "name", term: "牛丼" },
        { kind: "en", term: "Gyudon (beef rice bowl)" },
        { kind: "reading", term: "ぎゅうどん" },
        { kind: "en", term: "beef bowl" },
      ]),
    );
    const [row] = await db.select({ searchKey: foods.searchKey }).from(foods).where(eq(foods.id, TKG));
    expect(row!.searchKey).toBe(normalizeSearch("卵かけごはん"));
  });
});

describe("recomputing the dishes (FOOD-16)", () => {
  let dedicated: TestDatabase;
  let client: postgres.Sql;
  let own: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    dedicated = await createTestDatabase();
    client = postgres(dedicated.url, { max: 1, onnotice: () => undefined });
    own = drizzle(client, { schema });
  });

  afterAll(async () => {
    await client?.end();
    await dedicated?.drop();
  });

  /** The data with 食品番号 `ref`'s kcal (and its other values) replaced: a table update. */
  const withTable = (ref: string, change: Partial<(typeof mextData.foods)[number]["nutrients"]>) => ({
    ...defaultSeedData,
    mext: { ...mextData, foods: mextData.foods.map((food) => (food.ref === ref ? { ...food, nutrients: { ...food.nutrients, ...change } } : food)) },
  });

  it("follow a table update on the next seed, and the entries logged before keep their values", async () => {
    const owner = await createUser(own);
    const [entry] = await own
      .insert(foodEntries)
      .values({ ownerId: owner.id, localDate: "2026-06-01", meal: "lunch", foodId: CURRY_RICE, nameSnapshot: "カレーライス", unitSnapshot: "g", quantity: 450, calories: 628.02, basisCalories: 139.56, caloriesSrc: "recipe", estimateSnapshot: true })
      .returning();
    const before = await own.select({ version: foods.version, updatedAt: foods.updatedAt }).from(foods).where(eq(foods.id, CURRY_RICE));

    // Reseeding unchanged data rewrites nothing.
    await runSeed(dedicated.url, defaultSeedData);
    expect(await own.select({ version: foods.version, updatedAt: foods.updatedAt }).from(foods).where(eq(foods.id, CURRY_RICE))).toEqual(before);

    // ごはん(精白米) 156 → 200 kcal: (200 × 2.5 + 119 × 2) / 4.5 = 738 / 4.5 = 164 kcal per 100 g.
    await runSeed(dedicated.url, withTable("01088", { calories: 200 }));
    expect((await valuesOf(CURRY_RICE, own))!.calories).toBe(164);
    // A component losing a value takes it from every dish made of it: 18001 without salt.
    await runSeed(dedicated.url, withTable("18001", { saltG: null }));
    const [noSalt] = await own.select({ saltG: foods.saltG, saltSrc: foods.saltSrc, calories: foods.calories }).from(foods).where(eq(foods.id, CURRY_RICE));
    expect(noSalt).toEqual({ saltG: null, saltSrc: null, calories: 139.56 });

    const [kept] = await own.select({ calories: foodEntries.calories, basisCalories: foodEntries.basisCalories, estimateSnapshot: foodEntries.estimateSnapshot }).from(foodEntries).where(eq(foodEntries.id, entry!.id));
    expect(kept).toEqual({ calories: 628.02, basisCalories: 139.56, estimateSnapshot: true });

    await runSeed(dedicated.url, defaultSeedData);
    expect(await valuesOf(CURRY_RICE, own)).toEqual({ calories: 139.56, proteinG: 2.456, fatG: 4.167, carbG: 24.211, sugarG: 22.978, fiberG: 1.233, saltG: 0.756 });
  });

  it("follow a corrected recipe, and archive a dish the file drops with its components gone", async () => {
    const curry = dishesData.dishes.find((dish) => dish.slug === "dish-curry-rice")!;
    const corrected = {
      ...defaultSeedData,
      dishes: { ...dishesData, dishes: dishesData.dishes.map((dish) => (dish === curry ? { ...dish, grams: 500, components: [curry.components[0]!, { food: "mext-18001", grams: 250 }] } : dish)) },
    };
    await runSeed(dedicated.url, corrected);
    // (156 × 2.5 + 119 × 2.5) / 5 = 687.5 / 5 = 137.5
    expect((await valuesOf(CURRY_RICE, own))!.calories).toBe(137.5);
    expect((await own.select({ grams: dishComponents.grams }).from(dishComponents).where(eq(dishComponents.dishFoodId, CURRY_RICE)).orderBy(dishComponents.position)).map((row) => row.grams)).toEqual([250, 250]);
    expect((await own.select({ quantity: foodServings.quantity }).from(foodServings).where(eq(foodServings.foodId, CURRY_RICE)))[0]!.quantity).toBe(500);

    await runSeed(dedicated.url, { ...defaultSeedData, dishes: { ...dishesData, dishes: dishesData.dishes.filter((dish) => dish !== curry) } });
    const [archived] = await own.select({ archivedAt: foods.archivedAt }).from(foods).where(eq(foods.id, CURRY_RICE));
    expect(archived!.archivedAt).not.toBeNull();
    expect(await own.select().from(dishComponents).where(eq(dishComponents.dishFoodId, CURRY_RICE))).toEqual([]);

    await runSeed(dedicated.url, defaultSeedData);
    const [back] = await own.select({ archivedAt: foods.archivedAt }).from(foods).where(eq(foods.id, CURRY_RICE));
    expect(back!.archivedAt).toBeNull();
    expect(await own.select().from(dishComponents).where(eq(dishComponents.dishFoodId, CURRY_RICE))).toHaveLength(2);
  });

  it("stop before writing anything when a component is no table food of the catalog", async () => {
    const naming = (food: string) => ({
      ...defaultSeedData,
      dishes: { ...dishesData, dishes: [{ ...dishesData.dishes[0]!, components: [{ food, grams: 100 }] }] },
    });
    await expect(runSeed(dedicated.url, naming("mext-99999"))).rejects.toThrow("names mext-99999, which is not a catalog food");
    await expect(runSeed(dedicated.url, naming("milk"))).rejects.toThrow("names milk, which is not a table food (typical)");
    expect(await own.select().from(dishComponents).where(eq(dishComponents.dishFoodId, CURRY_RICE))).toHaveLength(2);
  });
});
