import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";

import { runMigrations } from "@/server/db/migrate";

import type { TestDatabase } from "../../support/test-database";
import { createEmptyDatabase, migrationsUpTo } from "./migration-support";

/**
 * FOOD-15: the migration that adds each entry's value sources backfills the entries already logged, from the
 * real state before it (the migrations up to 0008 as merged). Production entries predate the MEXT tables, so an
 * entry of a common food gets `typical` and one of an own food `user`, only beside a value it has; an entry
 * whose food no longer exists keeps no source (nothing says where its values came from).
 */

const databases: TestDatabase[] = [];

afterEach(async () => {
  while (databases.length > 0) await databases.pop()!.drop();
});

const BEFORE_FOOD15 = "0008_food_search";
const SOURCES = ["calories_src", "protein_src", "fat_src", "carb_src", "sugar_src", "fiber_src", "salt_src"] as const;

async function withClient<T>(url: string, run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

describe("the entry provenance migration (FOOD-15)", () => {
  it("backfills typical for common foods' entries and user for own ones, only beside present values", async () => {
    const db = await createEmptyDatabase();
    databases.push(db);
    const before = migrationsUpTo(BEFORE_FOOD15, "FOOD-15");
    try {
      await runMigrations(db.url, before.folder);
    } finally {
      before.remove();
    }

    const ids = await withClient(db.url, async (sql) => {
      const [user] = await sql<{ id: string }[]>`INSERT INTO users (google_sub) VALUES ('food15-migration') RETURNING id`;
      const owner = user!.id;
      // A common food as the 0008-era seed stored it (typical values, sugar and fiber missing).
      const [common] = await sql<{ id: string }[]>`
        INSERT INTO foods (owner_id, catalog_slug, name, name_en, kind, base_unit, origin, search_key,
                           calories, protein_g, fat_g, carb_g, salt_g, calories_src, protein_src, fat_src, carb_src, salt_src)
        VALUES (NULL, 'food15-onigiri', 'おにぎり', 'Onigiri', 'product', 'g', 'typical', 'おにぎり',
                175, 4, 1.6, 36, 1, 'typical', 'typical', 'typical', 'typical', 'typical') RETURNING id`;
      const [own] = await sql<{ id: string }[]>`
        INSERT INTO foods (owner_id, name, base_unit, origin, search_key, calories, protein_g, fat_g, carb_g, calories_src, protein_src, fat_src, carb_src)
        VALUES (${owner}, 'granola', 'g', 'user', 'granola', 420, 9, 14, 64, 'user', 'user', 'user', 'user') RETURNING id`;
      const entry = async (foodId: string | null, values: { calories: number; protein: number; fat: number; carb: number; salt: number | null }) => {
        const [row] = await sql<{ id: string }[]>`
          INSERT INTO food_entries (owner_id, local_date, meal, food_id, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g, salt_g)
          VALUES (${owner}, '2026-12-01', 'lunch', ${foodId}, 'x', 'g', 100, ${values.calories}, ${values.protein}, ${values.fat}, ${values.carb}, ${values.salt})
          RETURNING id`;
        return row!.id;
      };
      return {
        common: await entry(common!.id, { calories: 175, protein: 4, fat: 1.6, carb: 36, salt: 1 }),
        own: await entry(own!.id, { calories: 420, protein: 9, fat: 14, carb: 64, salt: null }),
        orphan: await entry(null, { calories: 100, protein: 1, fat: 1, carb: 1, salt: 0 }),
      };
    });

    await runMigrations(db.url);

    const rows = await withClient(db.url, (sql) => sql<Record<string, unknown>[]>`SELECT * FROM food_entries`);
    const sourcesOf = (id: string) => {
      const row = rows.find((candidate) => candidate.id === id)!;
      return SOURCES.map((column) => row[column]);
    };
    expect(sourcesOf(ids.common)).toEqual(["typical", "typical", "typical", "typical", null, null, "typical"]);
    expect(sourcesOf(ids.own)).toEqual(["user", "user", "user", "user", null, null, null]);
    expect(sourcesOf(ids.orphan)).toEqual(Array(7).fill(null));
  });
});
