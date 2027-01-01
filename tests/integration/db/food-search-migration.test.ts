import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";

import { runMigrations } from "@/server/db/migrate";
import { catalogFoodRows, catalogSearchTermRows, foodSourceRow, runSeed } from "@/server/db/seed";
import { normalizeSearch } from "@/shared/search";

import type { TestDatabase } from "../../support/test-database";
import { createEmptyDatabase, migrationsUpTo } from "./migration-support";

/**
 * FOOD-12: the migration that adds `foods.search_key` and `food_search_terms`
 * starts from the real state before it (the migrations up to 0007 as merged,
 * the catalog as the FOOD-11 seed wrote it, own foods), backfills every key,
 * and the seed that runs after it leaves every key equal to
 * `normalizeSearch(name)` without touching the own foods' versions.
 */

const databases: TestDatabase[] = [];

afterEach(async () => {
  while (databases.length > 0) await databases.pop()!.drop();
});

const BEFORE_FOOD12 = "0007_food_provenance";

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

async function withClient<T>(url: string, run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

type KeyRow = { id: string; owner_id: string | null; name: string; search_key: string; version: number; updated_at: Date };

describe("the food search migration (FOOD-12)", () => {
  it("backfills every search key, and the seed makes each one normalizeSearch(name)", async () => {
    const db = await createEmptyDatabase();
    databases.push(db);
    const before = migrationsUpTo(BEFORE_FOOD12, "FOOD-12");
    try {
      await runMigrations(db.url, before.folder);
    } finally {
      before.remove();
    }

    // Names whose SQL backfill may differ from normalizeSearch (symbols, full-width marks) as well as plain ones.
    const ownNames = ["ブロッコリー(自家製)", "★プロテイン ＃1 〜朝〜", "ﾊﾟｯｸごはん 200g", "Granola Bar"];
    await withClient(db.url, async (sql) => {
      const source = foodSourceRow();
      await sql`INSERT INTO food_sources ${sql(Object.fromEntries(Object.entries(source).map(([k, v]) => [snake(k), v])) as Record<string, string>)}`;
      // The catalog as the FOOD-11 seed wrote it: every column but the key this migration adds.
      const rows = catalogFoodRows().map((row) =>
        Object.fromEntries(
          Object.entries(row)
            .filter(([k]) => k !== "searchKey")
            .map(([k, v]) => [snake(k), v ?? null]),
        ),
      );
      expect(rows.length).toBeGreaterThan(2500);
      for (let start = 0; start < rows.length; start += 500) {
        await sql`INSERT INTO foods ${sql(rows.slice(start, start + 500) as Record<string, string>[])}`;
      }
      const [user] = await sql<{ id: string }[]>`INSERT INTO users (google_sub) VALUES ('food12-migration') RETURNING id`;
      for (const name of ownNames) {
        await sql`
          INSERT INTO foods (owner_id, name, base_unit, origin, calories, calories_src, protein_g, protein_src, fat_g, fat_src, carb_g, carb_src)
          VALUES (${user!.id}, ${name}, 'g', 'user', 100, 'user', 1, 'user', 1, 'user', 1, 'user')`;
      }
    });

    await runMigrations(db.url);

    const keys = (sql: postgres.Sql) => sql<KeyRow[]>`SELECT id, owner_id, name, search_key, version, updated_at FROM foods ORDER BY id`;
    const migrated = await withClient(db.url, keys);
    expect(migrated.every((row) => typeof row.search_key === "string")).toBe(true);
    const broccoli = migrated.find((row) => row.name === "ブロッコリー(自家製)")!;
    expect(broccoli.search_key).toBe("ぶろっこり自家製");
    // No terms before the seed writes them.
    expect(await withClient(db.url, (sql) => sql`SELECT * FROM food_search_terms`)).toEqual([]);

    await runSeed(db.url);

    const seeded = await withClient(db.url, keys);
    for (const row of seeded) expect(row.search_key, row.name).toBe(normalizeSearch(row.name));
    const ownBefore = migrated.filter((row) => row.owner_id !== null);
    const ownAfter = seeded.filter((row) => row.owner_id !== null);
    expect(ownAfter.map((row) => row.name).sort()).toEqual([...ownNames].sort());
    // The key is rewritten; the food's version and update time are not.
    const withoutKey = (row: KeyRow) => ({ id: row.id, name: row.name, version: row.version, updated_at: row.updated_at });
    expect(ownAfter.map(withoutKey)).toEqual(ownBefore.map(withoutKey));
    const terms = await withClient(db.url, (sql) => sql<{ n: number }[]>`SELECT count(*)::int AS n FROM food_search_terms`);
    expect(terms[0]!.n).toBe(catalogSearchTermRows().length);
  });
});
