import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";

import { runMigrations } from "@/server/db/migrate";
import { runSeed, typicalCatalogFoodRows, typicalCatalogServingRows } from "@/server/db/seed";
import { catalogFoods } from "@/server/db/seed-data/foods";
import { MEXT_TWINS } from "@/server/db/seed-data/twins";

import type { TestDatabase } from "../../support/test-database";
import { createEmptyDatabase, migrationsUpTo } from "./migration-support";

/**
 * FOOD-10 (DESIGN-8 3.8): the migration that adds the origin of each food and
 * the source of each nutrient value backfills what is already stored. The 76
 * seed foods become `typical` (typical label values), their values
 * `typical`; own foods and their values become `user`; a missing value keeps
 * no source. Catalog servings become `estimate`, own ones `user`. It starts
 * from the real state before it: the migrations up to 0006 as merged, with
 * the catalog written as the 0006-era seed wrote it.
 */

const databases: TestDatabase[] = [];

afterEach(async () => {
  while (databases.length > 0) await databases.pop()!.drop();
});

const BEFORE_FOOD10 = "0006_session_duration";

const NUTRIENTS = [
  ["calories", "calories_src"],
  ["protein_g", "protein_src"],
  ["fat_g", "fat_src"],
  ["carb_g", "carb_src"],
  ["sugar_g", "sugar_src"],
  ["fiber_g", "fiber_src"],
  ["salt_g", "salt_src"],
] as const;

async function withClient<T>(url: string, run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

type FoodRow = Record<string, unknown> & { id: string; owner_id: string | null; origin: string };

describe("the food provenance migration (FOOD-10)", () => {
  it("marks the 76 seed foods typical and own foods user, value by value", async () => {
    const db = await createEmptyDatabase();
    databases.push(db);
    const before = migrationsUpTo(BEFORE_FOOD10, "FOOD-10");
    try {
      await runMigrations(db.url, before.folder);
    } finally {
      before.remove();
    }

    const catalog = typicalCatalogFoodRows();
    expect(catalog).toHaveLength(76);
    const own = await withClient(db.url, async (sql) => {
      // The catalog as the 0006-era seed stored it (its columns only).
      for (const row of catalog) {
        await sql`
          INSERT INTO foods (id, owner_id, catalog_slug, name, name_en, kind, base_unit, calories, protein_g, fat_g, carb_g, sugar_g, fiber_g, salt_g)
          VALUES (${row.id!}, NULL, ${row.catalogSlug!}, ${row.name}, ${row.nameEn!}, ${row.kind!}, ${row.baseUnit},
                  ${row.calories ?? null}, ${row.proteinG ?? null}, ${row.fatG ?? null}, ${row.carbG ?? null},
                  ${row.sugarG ?? null}, ${row.fiberG ?? null}, ${row.saltG ?? null})`;
      }
      for (const serving of typicalCatalogServingRows()) {
        await sql`
          INSERT INTO food_servings (id, owner_id, food_id, kind, label, label_en, quantity, position)
          VALUES (${serving.id!}, NULL, ${serving.foodId}, ${serving.kind}, ${serving.label}, ${serving.labelEn!}, ${serving.quantity}, ${serving.position!})`;
      }
      const [user] = await sql<{ id: string }[]>`INSERT INTO users (google_sub) VALUES ('food10-migration') RETURNING id`;
      const owner = user!.id;
      // One own food with every value, one with only the required ones (sugar, fiber, salt missing).
      const [full] = await sql<{ id: string }[]>`
        INSERT INTO foods (owner_id, name, base_unit, calories, protein_g, fat_g, carb_g, sugar_g, fiber_g, salt_g)
        VALUES (${owner}, 'full', 'g', 420, 9, 14, 64, 20, 6, 0) RETURNING id`;
      const [core] = await sql<{ id: string }[]>`
        INSERT INTO foods (owner_id, name, base_unit, calories, protein_g, fat_g, carb_g)
        VALUES (${owner}, 'core', 'ml', 60, 3, 2, 5) RETURNING id`;
      await sql`INSERT INTO food_servings (owner_id, food_id, kind, label, quantity) VALUES (${owner}, ${full!.id}, 'serving', '1杯', 40)`;
      // An entry of a seed food that FOOD-11 turns into its table twin.
      const rice = catalog.find((row) => row.catalogSlug === "rice-cooked")!;
      const [entry] = await sql<{ id: string }[]>`
        INSERT INTO food_entries (owner_id, local_date, meal, food_id, name_snapshot, unit_snapshot, quantity, calories)
        VALUES (${owner}, '2026-12-01', 'lunch', ${rice.id!}, ${rice.name}, 'g', 150, 252) RETURNING id`;
      return { full: full!.id, core: core!.id, entry: entry!.id };
    });

    await runMigrations(db.url);

    const rows = await withClient(db.url, (sql) => sql<FoodRow[]>`SELECT * FROM foods`);
    const common = rows.filter((row) => row.owner_id === null);
    expect(common).toHaveLength(76);
    expect(new Set(common.map((row) => row.origin))).toEqual(new Set(["typical"]));
    // The seed data holds missing values; they must keep no source.
    let missing = 0;
    for (const row of common) {
      for (const [value, src] of NUTRIENTS) {
        if (row[value] === null) missing += 1;
        expect(row[src], `${String(row.catalog_slug)} ${src}`).toBe(row[value] === null ? null : "typical");
      }
      expect([row.source_id, row.source_ref, row.official_name]).toEqual([null, null, null]);
    }
    expect(missing).toBeGreaterThan(0);

    const byId = new Map(rows.map((row) => [row.id, row]));
    const full = byId.get(own.full)!;
    const core = byId.get(own.core)!;
    expect(full.origin).toBe("user");
    expect(NUTRIENTS.map(([, src]) => full[src])).toEqual(Array(7).fill("user"));
    expect(core.origin).toBe("user");
    expect(NUTRIENTS.map(([, src]) => core[src])).toEqual(["user", "user", "user", "user", null, null, null]);

    const servings = await withClient(db.url, (sql) => sql<{ owner_id: string | null; provenance: string }[]>`SELECT owner_id, provenance FROM food_servings`);
    expect(servings.filter((row) => row.owner_id === null).every((row) => row.provenance === "estimate")).toBe(true);
    expect(servings.filter((row) => row.owner_id === null)).toHaveLength(typicalCatalogServingRows().length);
    expect(servings.filter((row) => row.owner_id !== null).map((row) => row.provenance)).toEqual(["user"]);

    // The seed runs on the migrated database (every start does): it keeps the backfill of the seed foods
    // without a table twin and turns each twin into its table food in place (FOOD-11): same id, entries untouched.
    const entryBefore = await withClient(db.url, (sql) => sql`SELECT * FROM food_entries WHERE id = ${own.entry}`);
    await runSeed(db.url);
    const seeded = await withClient(db.url, (sql) => sql<FoodRow[]>`SELECT * FROM foods WHERE owner_id IS NULL`);
    const seededBySlug = new Map(seeded.map((row) => [row.catalog_slug as string, row]));
    const typicalSlugs = catalogFoods.filter((food) => MEXT_TWINS[food.slug] === undefined).map((food) => food.slug);
    expect(typicalSlugs.length).toBeGreaterThan(0);
    for (const row of common) {
      const slug = row.catalog_slug as string;
      const after = seededBySlug.get(slug)!;
      expect(after.id, slug).toBe(row.id);
      if (MEXT_TWINS[slug]) {
        expect([after.origin, after.source_ref, after.calories_src], slug).toEqual(["table", MEXT_TWINS[slug], "table"]);
      } else {
        expect([after.origin, after.source_ref], slug).toEqual(["typical", null]);
        for (const [value, src] of NUTRIENTS) expect(after[src], `${slug} ${src}`).toBe(after[value] === null ? null : "typical");
      }
    }
    expect(await withClient(db.url, (sql) => sql`SELECT * FROM food_entries WHERE id = ${own.entry}`)).toEqual(entryBefore);
  });
});
