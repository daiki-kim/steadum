import { and, count, eq, inArray, isNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { exercises, foodServings, foodSources, foods } from "@/server/db/schema";
import * as schema from "@/server/db/schema";
import { catalogExerciseRows, catalogFoodRows, catalogServingRows, runSeed } from "@/server/db/seed";
import { closeTestDb, getTestDb } from "../../support/db";
import { createTestDatabase, type TestDatabase } from "../../support/test-database";

// The shared run database is seeded by global setup; read it, never write it.
const db = getTestDb();

afterAll(async () => {
  await closeTestDb();
});

const commonExercises = () => db.select().from(exercises).where(isNull(exercises.ownerId));
const commonFoods = () => db.select().from(foods).where(isNull(foods.ownerId));

describe("common exercise catalog", () => {
  it("covers all seven major categories", async () => {
    const rows = await commonExercises();
    expect([...new Set(rows.map((row) => row.category))]).toEqual(
      expect.arrayContaining(["chest", "back", "legs", "shoulders", "arms", "core", "other"]),
    );
  });

  it("covers the cardio category with Running, Walking and Cycling, one side each (spec 6.1, WK-3)", async () => {
    const rows = await commonExercises();
    expect(new Set(rows.map((row) => row.category))).toEqual(
      new Set(["chest", "back", "legs", "shoulders", "arms", "core", "cardio", "other"]),
    );
    const cardio = rows.filter((row) => row.category === "cardio");
    expect(cardio.map((row) => [row.name, row.recordMode, row.sideMultiplier]).sort()).toEqual([
      ["Cycling", "cardio", 1],
      ["Running", "cardio", 1],
      ["Walking", "cardio", 1],
    ]);
  });

  it("has barbell, Smith machine and dumbbell bench press as separate exercises", async () => {
    const rows = await commonExercises();
    const bench = rows.filter((row) => row.name.endsWith("Bench Press") && !row.name.includes("Incline"));
    expect(bench.map((row) => row.equipment).sort()).toEqual(["barbell", "dumbbell", "smith-machine"]);
    expect(bench.map((row) => row.name).sort()).toEqual(
      ["Smith Machine Bench Press", "Dumbbell Bench Press", "Barbell Bench Press"].sort(),
    );
  });

  it("includes bodyweight exercises and exercises with side multiplier 2", async () => {
    const rows = await commonExercises();
    expect(rows.filter((row) => row.recordMode === "bodyweight").length).toBeGreaterThanOrEqual(5);
    expect(rows.filter((row) => row.sideMultiplier === 2).length).toBeGreaterThanOrEqual(5);
  });

  it("gives every preset an English name (UX-2: no Japanese name) and at least one muscle tag", async () => {
    const rows = await commonExercises();
    expect(rows.length).toBeGreaterThanOrEqual(50);
    for (const row of rows) {
      expect(row.name).toMatch(/^[A-Z][A-Za-z0-9' -]*$/);
      expect(row.muscleTags.length).toBeGreaterThan(0);
      expect(row.catalogSlug).toBeTruthy();
    }
  });
});

describe("common food catalog", () => {
  it("has at least 60 foods with Japanese and English names", async () => {
    const rows = await commonFoods();
    expect(rows.length).toBeGreaterThanOrEqual(60);
    for (const row of rows) expect(row.nameEn?.length ?? 0).toBeGreaterThan(0);
  });

  it("includes both general ingredients and commercial products, solids and drinks", async () => {
    const rows = await commonFoods();
    expect(rows.filter((row) => row.kind === "ingredient").length).toBeGreaterThanOrEqual(20);
    expect(rows.filter((row) => row.kind === "product").length).toBeGreaterThanOrEqual(15);
    expect(rows.some((row) => row.baseUnit === "ml")).toBe(true);
    expect(rows.some((row) => row.baseUnit === "g")).toBe(true);
  });

  // Spec 7.1: general ingredients such as meat, fish, rice and vegetables / packaged foods, drinks and supplements. There is no category
  // column, so each group is named by its foods (Japanese name) and checked for its kind and unit.
  it.each([
    ["meat (肉)", /^(鶏(むね|もも|ひき)|豚|牛(もも|ひき)|ささみ)/, "ingredient", "g"],
    ["fish (魚)", /^(しろさけ|まさば|まぐろ|えび)/, "ingredient", "g"],
    ["rice (米)", /^ごはん/, "ingredient", "g"],
    ["vegetables (野菜)", /^(ブロッコリー|キャベツ|トマト|ほうれん草|にんじん|たまねぎ|もやし)/, "ingredient", "g"],
    ["commercial foods (市販の食品)", /^(おにぎり|サラダチキン|冷凍餃子|カップ麺)/, "product", "g"],
    ["commercial drinks (市販の飲料)", /^(スポーツドリンク|コーラ|緑茶|缶コーヒー|オレンジジュース)/, "product", "ml"],
    ["supplements (栄養補助食品)", /^(ホエイプロテイン|プロテインバー|プロテイン飲料|ゼリー飲料)/, null, null],
  ] as const)("includes %s", async (_group, name, kind, unit) => {
    // The hand-written seed foods: since FOOD-13 the table foods carry everyday names too (豚汁, えびグラタン), and
    // their kind follows the table's food group instead, and the recipe dishes (FOOD-16: 豚丼, まぐろのにぎり寿司) are prepared dishes.
    const rows = (await commonFoods()).filter((row) => name.test(row.name) && !row.catalogSlug!.startsWith("mext-") && row.origin !== "recipe");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(row.kind, row.name).toBe(kind ?? "product");
      if (unit) expect(row.baseUnit, row.name).toBe(unit);
    }
  });

  it("includes supplements both as a powder (g) and as a drink (ml)", async () => {
    const rows = (await commonFoods()).filter((row) => /プロテイン/.test(row.name));
    expect(new Set(rows.map((row) => row.baseUnit))).toEqual(new Set(["g", "ml"]));
  });

  it("includes foods with missing nutrient values stored as NULL, not 0", async () => {
    const missing = await db
      .select()
      .from(foods)
      .where(and(isNull(foods.ownerId), or(isNull(foods.sugarG), isNull(foods.fiberG), isNull(foods.saltG))));
    expect(missing.length).toBeGreaterThanOrEqual(3);
  });

  it("includes package-size and per-serving conversion candidates", async () => {
    const ids = (await commonFoods()).map((row) => row.id);
    const servings = await db.select().from(foodServings).where(inArray(foodServings.foodId, ids));
    expect(servings.some((row) => row.kind === "package")).toBe(true);
    expect(servings.some((row) => row.kind === "serving")).toBe(true);
    for (const row of servings) expect(row.ownerId).toBeNull();
  });

  it("keeps sugar + fiber consistent with carbohydrate where all three are known", async () => {
    for (const row of await commonFoods()) {
      if (row.carbG == null || row.sugarG == null || row.fiberG == null) continue;
      expect(Math.abs(row.sugarG + row.fiberG - row.carbG), row.name).toBeLessThanOrEqual(0.15);
    }
  });

  it("keeps calories roughly consistent with Atwater factors where PFC is known (hand-typed typical values)", async () => {
    // A typo check for the seed's hand-typed values. Table foods carry MEXT's
    // energies, computed from other components (alcohol, organic acids), so
    // they are checked against the data file instead (mext-seed.test.ts).
    for (const row of await commonFoods()) {
      if (row.origin !== "typical") continue;
      if (row.calories == null || row.proteinG == null || row.fatG == null || row.carbG == null) continue;
      const estimate = 4 * row.proteinG + 9 * row.fatG + 4 * row.carbG;
      // Alcohol and fibre make real labels deviate; this only catches typos like a misplaced digit.
      expect(Math.abs(estimate - row.calories), row.name).toBeLessThanOrEqual(Math.max(25, row.calories * 0.25));
    }
  });
});

describe("catalog ids", () => {
  it("are RFC 9562 UUIDs that zod's z.uuid() accepts", () => {
    const ids = [...catalogExerciseRows(), ...catalogFoodRows(), ...catalogServingRows()].map((row) => row.id);
    expect(ids.length).toBeGreaterThan(100);
    expect(new Set(ids).size).toBe(ids.length);
    const uuid = z.uuid();
    expect(ids.filter((id) => !uuid.safeParse(id).success)).toEqual([]);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("are the same ids the database holds", async () => {
    const seeded = new Set((await commonExercises()).map((row) => row.id));
    for (const row of catalogExerciseRows()) expect(seeded.has(row.id!), row.catalogSlug!).toBe(true);
  });
});

describe("seed idempotency", () => {
  let dedicated: TestDatabase;

  beforeAll(async () => {
    dedicated = await createTestDatabase();
  });

  afterAll(async () => {
    await dedicated?.drop();
  });

  it("running the seed again changes nothing", async () => {
    const sql = postgres(dedicated.url, { max: 1, onnotice: () => undefined });
    const own = drizzle(sql, { schema });
    const snapshot = async () => ({
      exercises: await own.select().from(exercises).orderBy(exercises.id),
      foods: await own.select().from(foods).orderBy(foods.id),
      servings: await own.select().from(foodServings).orderBy(foodServings.id),
      sources: await own.select().from(foodSources).orderBy(foodSources.id),
    });
    try {
      const before = await snapshot();
      await runSeed(dedicated.url);
      await runSeed(dedicated.url);
      const after = await snapshot();
      expect(after).toEqual(before);
      const [dupes] = await own
        .select({ n: count() })
        .from(exercises)
        .where(and(isNull(exercises.ownerId), eq(exercises.catalogSlug, "barbell-bench-press")));
      expect(dupes?.n).toBe(1);
    } finally {
      await sql.end();
    }
  });

  it("updates a catalog row in place when its value differs from the seed data", async () => {
    const sql = postgres(dedicated.url, { max: 1, onnotice: () => undefined });
    const own = drizzle(sql, { schema });
    const slug = "barbell-bench-press";
    try {
      const [before] = await own.select().from(exercises).where(eq(exercises.catalogSlug, slug));
      await own.update(exercises).set({ name: "古い名前", sideMultiplier: 2 }).where(eq(exercises.catalogSlug, slug));
      const [food] = await own.select().from(foods).where(eq(foods.catalogSlug, "rice-cooked"));
      await own.update(foods).set({ calories: 999, sugarG: null, sugarSrc: null }).where(eq(foods.id, food!.id));

      await runSeed(dedicated.url);

      const [after] = await own.select().from(exercises).where(eq(exercises.catalogSlug, slug));
      expect(after).toEqual(before);
      const [foodAfter] = await own.select().from(foods).where(eq(foods.id, food!.id));
      expect(foodAfter).toEqual(food);
    } finally {
      await sql.end();
    }
  });
});
