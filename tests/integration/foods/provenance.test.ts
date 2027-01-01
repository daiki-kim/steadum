import { count, eq, getTableColumns, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteAccount } from "@/server/account";
import { closeAllDbClients } from "@/server/db/client";
import { foodServings, foodSources, foods, ownedTables } from "@/server/db/schema";
import { catalogId, typicalCatalogFoodRows } from "@/server/db/seed";
import { MEXT_TWINS } from "@/server/db/seed-data/twins";
import {
  FOOD_ORIGINS as DB_FOOD_ORIGINS,
  FOOD_SOURCE_KINDS,
  NUTRIENT_SOURCES as DB_NUTRIENT_SOURCES,
  SERVING_PROVENANCES as DB_SERVING_PROVENANCES,
} from "@/server/db/tables/enums";
import { buildExport } from "@/server/export";
import { foodRoutes, getFood } from "@/server/foods";
import { createFoodEntry } from "@/server/meals";
import { FOOD_ORIGINS, NUTRIENT_SOURCES, SERVING_PROVENANCES } from "@/shared/foods";

import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestId } from "../../support/db";
import { expectConstraintViolation } from "../db/fixtures";
import { call, createOwner, testAuth } from "../http/support";

/**
 * FOOD-10 (DESIGN-8 3.4, 3.8): every food says where it came from (`origin`)
 * and every nutrient value where that value came from (`*_src`), checked by
 * the database, written by the API for own foods and carried by the export.
 */

const db = getTestDb();
const routes = foodRoutes(testAuth);
const PATH = "/api/v1/foods";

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

/** Nutrient key, its source key, its SQL name in constraint names. */
const PAIRS = [
  ["calories", "caloriesSrc", "calories"],
  ["proteinG", "proteinSrc", "protein"],
  ["fatG", "fatSrc", "fat"],
  ["carbG", "carbSrc", "carb"],
  ["sugarG", "sugarSrc", "sugar"],
  ["fiberG", "fiberSrc", "fiber"],
  ["saltG", "saltSrc", "salt"],
] as const;

type FoodInsert = typeof foods.$inferInsert;

/** Plausible per-100 g values (sugar + fiber = carb, Atwater-consistent), so catalog-wide seed checks stay true. */
const VALUES = { calories: 105, proteinG: 5, fatG: 5, carbG: 10, sugarG: 8, fiberG: 2, saltG: 0.1 } as const;

/** A common food with every value known and sourced `typical` (all nutrients are optional on common rows). */
function commonFood(overrides: Partial<FoodInsert> = {}): FoodInsert {
  const slug = uniqueTestId("food10");
  return {
    ownerId: null,
    catalogSlug: slug,
    name: slug,
    nameEn: slug,
    searchKey: slug,
    kind: "ingredient",
    baseUnit: "g",
    origin: "typical",
    ...Object.fromEntries(PAIRS.flatMap(([value, src]) => [[value, VALUES[value]], [src, "typical"]])),
    ...overrides,
  };
}

async function ownFood(ownerId: string, overrides: Partial<FoodInsert> = {}): Promise<FoodInsert> {
  return {
    ownerId,
    name: uniqueTestId("own"),
    searchKey: "own",
    baseUnit: "g",
    origin: "user",
    ...Object.fromEntries(PAIRS.flatMap(([value, src]) => [[value, VALUES[value]], [src, "user"]])),
    ...overrides,
  };
}

/**
 * Runs `run` in a transaction that is rolled back afterwards, so common rows
 * written by a test never reach the shared catalog other files read.
 */
async function rolledBack<T>(run: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>): Promise<T> {
  const rollback = new Error("rollback");
  let result: T | undefined;
  try {
    await db.transaction(async (tx) => {
      result = await run(tx);
      throw rollback;
    });
  } catch (error) {
    // A write the database refused propagates as it is.
    if (error !== rollback) throw error;
  }
  return result!;
}

async function newSource(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  const [row] = await tx
    .insert(foodSources)
    .values({ slug: uniqueTestId("source"), kind: "table", titleJa: "成分表", titleEn: "Food tables" })
    .returning();
  return row!;
}

describe("shared vocabulary", () => {
  it("matches the value sets of the schema and of the CHECK constraints in the database", async () => {
    expect(FOOD_ORIGINS).toEqual(DB_FOOD_ORIGINS);
    expect(NUTRIENT_SOURCES).toEqual(DB_NUTRIENT_SOURCES);
    expect(SERVING_PROVENANCES).toEqual(DB_SERVING_PROVENANCES);
    const valuesOf = async (name: string) => {
      const rows = await db.execute<{ def: string }>(
        sql`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ${name}`,
      );
      expect(rows, name).toHaveLength(1);
      return [...rows[0]!.def.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    };
    expect(await valuesOf("food_origin_valid")).toEqual([...FOOD_ORIGINS]);
    expect(await valuesOf("food_serving_provenance_valid")).toEqual([...SERVING_PROVENANCES]);
    expect(await valuesOf("food_source_kind_valid")).toEqual([...FOOD_SOURCE_KINDS]);
    for (const [, , name] of PAIRS) {
      expect(await valuesOf(`food_${name}_src_valid`)).toEqual([...NUTRIENT_SOURCES]);
    }
  });
});

describe("nutrient sources (CHECK)", () => {
  it.each(PAIRS)("rejects a %s value without a source", async (value, src, name) => {
    await expectConstraintViolation(
      () => db.insert(foods).values(commonFood({ [value]: 12, [src]: null })),
      `food_${name}_src_pairs`,
      "23514",
    );
  });

  it.each(PAIRS)("rejects a %s source without a value", async (value, src, name) => {
    await expectConstraintViolation(
      () => db.insert(foods).values(commonFood({ [value]: null, [src]: "typical" })),
      `food_${name}_src_pairs`,
      "23514",
    );
  });

  it("accepts a missing value with no source, and a value with one", async () => {
    const [row] = await rolledBack((tx) =>
      tx
        .insert(foods)
        .values(commonFood({ sugarG: null, sugarSrc: null, fiberG: 0, fiberSrc: "typical" }))
        .returning(),
    );
    expect([row!.sugarG, row!.sugarSrc, row!.fiberG, row!.fiberSrc]).toEqual([null, null, 0, "typical"]);
  });

  it.each(PAIRS)("keeps %s source user on own foods only", async (value, src, name) => {
    const owner = await createOwner();
    await expectConstraintViolation(
      () => db.insert(foods).values(commonFood({ [src]: "user" })),
      `food_${name}_src_owner`,
      "23514",
    );
    await expectConstraintViolation(
      async () => db.insert(foods).values(await ownFood(owner, { [src]: "typical" })),
      `food_${name}_src_owner`,
      "23514",
    );
    // The check must not stop a value-less pair (both NULL) on either side.
    if (value === "sugarG" || value === "fiberG" || value === "saltG") {
      await db.insert(foods).values(await ownFood(owner, { [value]: null, [src]: null }));
    }
  });

  it("rejects an unknown source", async () => {
    await expectConstraintViolation(
      () => db.insert(foods).values(commonFood({ caloriesSrc: "guess" as never })),
      "food_calories_src_valid",
      "23514",
    );
  });
});

describe("food origin (CHECK)", () => {
  it.each(["table", "recipe", "typical"] as const)("refuses common origin %s on an own food", async (origin) => {
    const owner = await createOwner();
    await expectConstraintViolation(
      async () => db.insert(foods).values(await ownFood(owner, { origin })),
      "food_origin_common_only",
      "23514",
    );
  });

  it("refuses origin user on a common food", async () => {
    await expectConstraintViolation(
      () => db.insert(foods).values(commonFood({ origin: "user" })),
      "food_origin_common_only",
      "23514",
    );
  });

  it("requires a table food to name its source and its food number, and only a table food", async () => {
    await expectConstraintViolation(
      () => db.insert(foods).values(commonFood({ origin: "table", sourceRef: "01088" })),
      "food_table_requires_source",
      "23514",
    );
    await expectConstraintViolation(
      () => rolledBack(async (tx) => tx.insert(foods).values(commonFood({ origin: "table", sourceId: (await newSource(tx)).id }))),
      "food_table_requires_source",
      "23514",
    );
    await expectConstraintViolation(
      () =>
        rolledBack(async (tx) =>
          tx.insert(foods).values(commonFood({ origin: "typical", sourceId: (await newSource(tx)).id, sourceRef: "01088" })),
        ),
      "food_table_requires_source",
      "23514",
    );
    const { row, source } = await rolledBack(async (tx) => {
      const source = await newSource(tx);
      const [row] = await tx
        .insert(foods)
        .values(commonFood({ origin: "table", sourceId: source.id, sourceRef: "01088", caloriesSrc: "table" }))
        .returning();
      return { row, source };
    });
    expect(row).toMatchObject({ origin: "table", sourceRef: "01088", sourceId: source.id });
  });

  it("rejects an unknown origin", async () => {
    const owner = await createOwner();
    await expectConstraintViolation(
      async () => db.insert(foods).values(await ownFood(owner, { origin: "import" as never })),
      "food_origin_valid",
      "23514",
    );
  });
});

describe("serving provenance (CHECK)", () => {
  it("is estimate on common servings and user on own ones", async () => {
    const owner = await createOwner();
    const [own] = await db.insert(foods).values(await ownFood(owner)).returning();
    const serving = { kind: "serving" as const, label: "1個", labelEn: "1 piece", quantity: 50, position: 0 };
    await expectConstraintViolation(
      () =>
        rolledBack(async (tx) => {
          const [common] = await tx.insert(foods).values(commonFood()).returning();
          await tx.insert(foodServings).values({ ...serving, ownerId: null, foodId: common!.id, provenance: "user" });
        }),
      "food_serving_provenance_owner",
      "23514",
    );
    const estimate = await rolledBack(async (tx) => {
      const [common] = await tx.insert(foods).values(commonFood()).returning();
      const [row] = await tx.insert(foodServings).values({ ...serving, ownerId: null, foodId: common!.id, provenance: "estimate" }).returning();
      return row!;
    });
    expect(estimate.provenance).toBe("estimate");
    await expectConstraintViolation(
      () => db.insert(foodServings).values({ ...serving, ownerId: owner, foodId: own!.id, provenance: "estimate" }),
      "food_serving_provenance_owner",
      "23514",
    );
    // An own serving written without a provenance is the user's.
    const [row] = await db.insert(foodServings).values({ ...serving, ownerId: owner, foodId: own!.id }).returning();
    expect(row!.provenance).toBe("user");
  });
});

async function stored(id: string) {
  const [row] = await db.select().from(foods).where(eq(foods.id, id));
  return row!;
}

const sources = (row: Record<string, unknown>) => Object.fromEntries(PAIRS.map(([, src]) => [src, row[src]]));

describe("value sources in the API (FOOD-15)", () => {
  const get = (owner: string, id: string) => call(routes.get, `${PATH}/${id}`, { owner, params: { id } });

  it("answers each value's source beside it: a table food's derived sugar, a typical food's missing values", async () => {
    const owner = await createOwner();
    const rice = await get(owner, catalogId("food", "rice-cooked"));
    expect(rice.status).toBe(200);
    expect(rice.json).toMatchObject({
      origin: "table",
      sources: { calories: "table", proteinG: "table", fatG: "table", carbG: "table", sugarG: "derived", fiberG: "table", saltG: "table" },
    });
    const onigiri = await get(owner, catalogId("food", "onigiri-salmon"));
    expect(onigiri.json).toMatchObject({
      origin: "typical",
      sugarG: null,
      sources: { calories: "typical", proteinG: "typical", fatG: "typical", carbG: "typical", sugarG: null, fiberG: null, saltG: "typical" },
    });
  });

  it("answers the stored source, whatever the origin (a recipe value, a derived one on a common row)", async () => {
    const owner = await createOwner();
    // Rolled back: catalog-wide checks of other files share this database.
    const food = await rolledBack(async (tx) => {
      const [row] = await tx.insert(foods).values(commonFood({ origin: "recipe", caloriesSrc: "recipe", sugarSrc: "derived", saltG: null, saltSrc: null })).returning();
      return getFood(tx, owner, row!.id);
    });
    expect(food).toMatchObject({ sources: { calories: "recipe", proteinG: "typical", sugarG: "derived", saltG: null } });
  });

  it("answers an own food's values as user, in lists too", async () => {
    const owner = await createOwner();
    const created = await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { name: `出所-${crypto.randomUUID().slice(0, 8)}`, baseUnit: "g", calories: 420, proteinG: 9, fatG: 14, carbG: 64, fiberG: null },
    });
    expect(created.json).toMatchObject({ sources: { calories: "user", proteinG: "user", fatG: "user", carbG: "user", sugarG: null, fiberG: null, saltG: null } });
    const list = await call(routes.list, `${PATH}?q=${encodeURIComponent(created.json!.name as string)}`, { owner });
    const items = (list.json as unknown as { items: { id: string; sources: unknown }[] }).items;
    expect(items.find((item) => item.id === created.json!.id)!.sources).toEqual(created.json!.sources);
  });
});

describe("own foods through the API", () => {
  it("creates with origin user and source user on every given value, none on an omitted one", async () => {
    const owner = await createOwner();
    const res = await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { name: "グラノーラ", baseUnit: "g", calories: 420, proteinG: 9, fatG: 14, carbG: 64, sugarG: 0, saltG: null },
    });
    expect(res.status).toBe(201);
    const row = await stored(res.json!.id as string);
    expect(row.origin).toBe("user");
    expect(sources(row)).toEqual({
      caloriesSrc: "user",
      proteinSrc: "user",
      fatSrc: "user",
      carbSrc: "user",
      sugarSrc: "user", // 0 is a value
      fiberSrc: null,
      saltSrc: null,
    });
    expect([row.sourceId, row.sourceRef, row.officialName]).toEqual([null, null, null]);
  });

  it("creates with every value given: all seven sources user, candidates user", async () => {
    const owner = await createOwner();
    const res = await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: {
        name: "プロテインバー",
        baseUnit: "g",
        calories: 380,
        proteinG: 30,
        fatG: 12,
        carbG: 40,
        sugarG: 20,
        fiberG: 5,
        saltG: 0.5,
        servings: [{ kind: "package", label: "1本", quantity: 45 }],
      },
    });
    expect(res.status).toBe(201);
    const id = res.json!.id as string;
    expect(Object.values(sources(await stored(id)))).toEqual(Array(7).fill("user"));
    const servings = await db.select().from(foodServings).where(eq(foodServings.foodId, id));
    expect(servings.map((row) => row.provenance)).toEqual(["user"]);
  });

  it("follows an edit: a cleared value loses its source, a new one gains user, omitted keys keep theirs", async () => {
    const owner = await createOwner();
    const created = await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { name: "ヨーグルト", baseUnit: "g", calories: 60, proteinG: 4, fatG: 3, carbG: 5, sugarG: 4 },
    });
    const id = created.json!.id as string;
    const res = await call(routes.update, `${PATH}/${id}`, {
      method: "PATCH",
      owner,
      key: crypto.randomUUID(),
      params: { id },
      body: { version: created.json!.version, sugarG: null, fiberG: 1.2, calories: 62 },
    });
    expect(res.status).toBe(200);
    expect(sources(await stored(id))).toEqual({
      caloriesSrc: "user",
      proteinSrc: "user",
      fatSrc: "user",
      carbSrc: "user",
      sugarSrc: null,
      fiberSrc: "user",
      saltSrc: null,
    });
  });

  it("refuses origin, sources and provenance in a request body (only the server writes them)", async () => {
    const owner = await createOwner();
    const base = { name: uniqueTestId("keys"), baseUnit: "g", calories: 100, proteinG: 1, fatG: 1, carbG: 1 };
    for (const extra of [{ origin: "table" }, { caloriesSrc: "table" }, { sourceRef: "01088" }, { officialName: "x" }]) {
      const res = await call(routes.create, PATH, { method: "POST", owner, key: crypto.randomUUID(), body: { ...base, ...extra } });
      expect(res.status, JSON.stringify(extra)).toBe(422);
    }
    const withServing = await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { ...base, servings: [{ kind: "serving", label: "1個", quantity: 30, provenance: "estimate" }] },
    });
    expect(withServing.status).toBe(422);
    const created = await call(routes.create, PATH, { method: "POST", owner, key: crypto.randomUUID(), body: base });
    const id = created.json!.id as string;
    const patched = await call(routes.update, `${PATH}/${id}`, {
      method: "PATCH",
      owner,
      key: crypto.randomUUID(),
      params: { id },
      body: { version: created.json!.version, proteinSrc: "table" },
    });
    expect(patched.status).toBe(422);
    const [left] = await db.select({ n: count() }).from(foods).where(eq(foods.ownerId, owner));
    expect(left!.n).toBe(1);
    expect((await stored(id)).proteinSrc).toBe("user");
  });

  it("adds a candidate to an own food as user", async () => {
    const owner = await createOwner();
    const created = await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { name: "牛乳", baseUnit: "ml", calories: 61, proteinG: 3.3, fatG: 3.8, carbG: 4.8 },
    });
    const id = created.json!.id as string;
    const res = await call(routes.addServing, `${PATH}/${id}/servings`, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      params: { id },
      body: { kind: "serving", label: "1杯", quantity: 200 },
    });
    expect(res.status).toBe(201);
    const servings = await db.select().from(foodServings).where(eq(foodServings.foodId, id));
    expect(servings.map((row) => row.provenance)).toEqual(["user"]);
  });
});

describe("export and withdrawal", () => {
  it("exports the origin, the seven sources and the candidates' provenance of own foods", async () => {
    const owner = await createOwner();
    await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: {
        name: "自作グラノーラ",
        baseUnit: "g",
        calories: 420,
        proteinG: 9,
        fatG: 14,
        carbG: 64,
        fiberG: 6,
        servings: [{ kind: "serving", label: "1杯", quantity: 40 }],
      },
    });
    const { document } = await db.transaction((tx) => buildExport(tx, owner, new Date("2026-12-01T00:00:00Z"), null));
    const [food] = document.foods as unknown as Record<string, unknown>[];
    expect(food).toMatchObject({
      origin: "user",
      sourceId: null,
      sourceRef: null,
      officialName: null,
      caloriesSrc: "user",
      proteinSrc: "user",
      fatSrc: "user",
      carbSrc: "user",
      sugarSrc: null,
      fiberSrc: "user",
      saltSrc: null,
      servings: [{ label: "1杯", provenance: "user" }],
    });
    // Every stored column is in the file (the export is the row minus its owner).
    const columns = Object.keys(getTableColumns(foods)).filter((key) => key !== "ownerId");
    expect(Object.keys(food!).sort()).toEqual([...columns, "servings"].sort());
  });

  it("exports an entry's value sources as logged (FOOD-15)", async () => {
    const owner = await createOwner();
    const logged = await createFoodEntry(db, owner, { localDate: "2026-06-01", meal: "lunch", foodId: catalogId("food", "rice-cooked"), quantity: 150 });
    const { document } = await db.transaction((tx) => buildExport(tx, owner, new Date("2026-12-01T00:00:00Z"), null));
    const [entry] = document.foodEntries as unknown as Record<string, unknown>[];
    expect(entry).toMatchObject({ id: logged.id, caloriesSrc: "table", sugarSrc: "derived", saltSrc: "table" });
  });

  it("leaves no owned row after the account is deleted, and the catalog as it was", async () => {
    const owner = await createOwner();
    const created = await call(routes.create, PATH, {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { name: "退会前の食品", baseUnit: "g", calories: 100, proteinG: 1, fatG: 1, carbG: 1, servings: [{ kind: "serving", label: "1個", quantity: 30 }] },
    });
    expect(created.status).toBe(201);
    const [commonBefore] = await db.select({ n: count() }).from(foods).where(isNull(foods.ownerId));
    const [sourcesBefore] = await db.select({ n: count() }).from(foodSources);

    await db.transaction((tx) => deleteAccount(tx, owner));

    for (const table of ownedTables) {
      const [left] = await db.select({ n: count() }).from(table).where(eq(table.ownerId, owner));
      expect(left!.n).toBe(0);
    }
    const [commonAfter] = await db.select({ n: count() }).from(foods).where(isNull(foods.ownerId));
    const [sourcesAfter] = await db.select({ n: count() }).from(foodSources);
    expect(commonAfter!.n).toBe(commonBefore!.n);
    expect(sourcesAfter!.n).toBe(sourcesBefore!.n);
  });
});

describe("the seeded catalog", () => {
  it("holds the 76 seed foods: table twins as table foods (FOOD-11), the rest typical, each candidate an estimate", async () => {
    const rows = await db.select().from(foods).where(isNull(foods.ownerId));
    const slugs = new Set(typicalCatalogFoodRows().map((row) => row.catalogSlug));
    const seeded = rows.filter((row) => slugs.has(row.catalogSlug));
    expect(seeded).toHaveLength(76);
    for (const row of seeded) {
      const twin = MEXT_TWINS[row.catalogSlug!] !== undefined;
      expect(row.origin, row.catalogSlug!).toBe(twin ? "table" : "typical");
      for (const [value, src] of PAIRS) {
        const expected = twin ? (src === "sugarSrc" ? "derived" : "table") : "typical";
        expect(row[src], `${row.catalogSlug} ${src}`).toBe(row[value] === null ? null : expected);
      }
    }
    const servings = await db.select().from(foodServings).where(isNull(foodServings.ownerId));
    const seededIds = new Set(seeded.map((row) => row.id));
    expect(servings.filter((row) => seededIds.has(row.foodId)).every((row) => row.provenance === "estimate")).toBe(true);
  });
});
