import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";

import { migrationsFolder, runMigrations } from "@/server/db/migrate";
import { runSeed } from "@/server/db/seed";
import { catalogExercises } from "@/server/db/seed-data/exercises";
import type { TestDatabase } from "../../support/test-database";
import { createEmptyDatabase, PRE_SQUASH_MIGRATIONS } from "./migration-support";

/**
 * REL-2: the migrations 0000–0003 were squashed into one 0000_init before
 * the new app first ran in production. The squashed migration must produce
 * exactly the schema the old chain produced, and a database migrated with
 * the old chain (a developer's local database) must get a clear error
 * instead of a half-applied 0000_init.
 */

const databases: TestDatabase[] = [];

async function emptyDatabase(): Promise<TestDatabase> {
  const db = await createEmptyDatabase();
  databases.push(db);
  return db;
}

afterEach(async () => {
  while (databases.length > 0) await databases.pop()!.drop();
});

async function withClient<T>(url: string, run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

/**
 * The schema of `public` as sorted lines: types, columns (with their
 * order, dropped columns not counted, type, nullability and default), constraints, indexes and
 * sequences. Two databases with the same lines have the same schema.
 */
async function schemaOf(url: string): Promise<string[]> {
  return withClient(url, async (sql) => {
    const rows = await sql<{ line: string }[]>`
      SELECT 'type ' || t.typname || ' ' || coalesce((SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid), t.typtype::text) AS line
        FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd')
      UNION ALL
      SELECT 'column ' || c.relname || '.' || row_number() OVER (PARTITION BY c.oid ORDER BY a.attnum) || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
             || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
             || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
      UNION ALL
      SELECT 'constraint ' || c.relname || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid)
        FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
      UNION ALL
      SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
      UNION ALL
      SELECT 'sequence ' || sequencename || ' ' || data_type FROM pg_sequences WHERE schemaname = 'public'
    `;
    return rows.map((row) => row.line).sort();
  });
}

/** A migrations folder holding only the first `count` migrations of `source` (journal and SQL files). */
function firstMigrations(source: string, count: number): { folder: string; remove: () => void } {
  const folder = mkdtempSync(path.join(tmpdir(), "REL-2-migrations-"));
  const journal = JSON.parse(readFileSync(path.join(source, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const entries = journal.entries.slice(0, count);
  mkdirSync(path.join(folder, "meta"));
  writeFileSync(path.join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) cpSync(path.join(source, `${entry.tag}.sql`), path.join(folder, `${entry.tag}.sql`));
  return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}

function journalTags(): string[] {
  const journal = JSON.parse(readFileSync(path.join(migrationsFolder(), "meta/_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  return journal.entries.map((entry) => entry.tag);
}

async function journalOf(url: string): Promise<string[]> {
  return withClient(url, async (sql) => {
    const rows = await sql<{ hash: string }[]>`SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id`;
    return rows.map((row) => row.hash);
  });
}

describe("squashed migrations (REL-2)", () => {
  it("db/migrations starts with the squash, 0000_init; later migrations follow it", () => {
    const tags = journalTags();
    expect(tags[0]).toBe("0000_init");
    // INV-2 added the first migration after the squash.
    expect(tags).toContain("0001_invites");
  });

  it("produce with 0000_init on an empty database exactly the schema of the old 0000–0003 chain", async () => {
    const [squashed, chained] = await Promise.all([emptyDatabase(), emptyDatabase()]);
    const squashOnly = firstMigrations(migrationsFolder(), 1);
    try {
      await runMigrations(squashed.url, squashOnly.folder);
    } finally {
      squashOnly.remove();
    }
    await runMigrations(chained.url, PRE_SQUASH_MIGRATIONS);

    const expected = await schemaOf(chained.url);
    // The comparison is not vacuous: the old chain's end state is there.
    expect(expected).toContain("column auth_sessions.7 email text not null");
    expect(expected.some((line) => line.startsWith("column exercises.") && line.includes(" name_en "))).toBe(false);
    expect(await schemaOf(squashed.url)).toEqual(expected);
  });

  it("with the seed after them, leave the presets exactly as the seed defines them (English names only)", async () => {
    const db = await emptyDatabase();
    await runMigrations(db.url);
    await runSeed(db.url);
    const rows = await withClient(db.url, (sql) => sql<{ catalog_slug: string; name: string }[]>`
      SELECT catalog_slug, name FROM exercises WHERE owner_id IS NULL
    `);
    expect(new Map(rows.map((row) => [row.catalog_slug, row.name]))).toEqual(
      new Map(catalogExercises.map((exercise) => [exercise.slug, exercise.name])),
    );
  });

  it("refuse, changing nothing, a database migrated with the old chain, and say how to recreate it", async () => {
    const db = await emptyDatabase();
    await runMigrations(db.url, PRE_SQUASH_MIGRATIONS);
    const before = { schema: await schemaOf(db.url), journal: await journalOf(db.url) };
    expect(before.journal).toHaveLength(4);

    await expect(runMigrations(db.url)).rejects.toThrow(
      new RegExp(`database "${db.name}" was migrated with the migrations squashed into 0000_init \\(REL-2\\); nothing was changed\\. Recreate it empty.*dropdb -U steadum --force ${db.name} && createdb -U steadum ${db.name}`),
    );
    expect({ schema: await schemaOf(db.url), journal: await journalOf(db.url) }).toEqual(before);
  });

  it("refuse a database that ran only part of the old chain too", async () => {
    const db = await emptyDatabase();
    // Only 0000_init_schema of the old chain, as a database last migrated
    // before 0001 was merged.
    const firstOnly = mkdtempSync(path.join(tmpdir(), "REL-2-pre-squash-"));
    try {
      const journal = JSON.parse(readFileSync(path.join(PRE_SQUASH_MIGRATIONS, "meta/_journal.json"), "utf8")) as { entries: unknown[] };
      mkdirSync(path.join(firstOnly, "meta"));
      writeFileSync(path.join(firstOnly, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }));
      cpSync(path.join(PRE_SQUASH_MIGRATIONS, "0000_init_schema.sql"), path.join(firstOnly, "0000_init_schema.sql"));
      await runMigrations(db.url, firstOnly);
    } finally {
      rmSync(firstOnly, { recursive: true, force: true });
    }
    expect(await journalOf(db.url)).toHaveLength(1);
    await expect(runMigrations(db.url)).rejects.toThrow(/squashed into 0000_init/);
  });

  it("apply again to a fully migrated database as a no-op", async () => {
    const db = await emptyDatabase();
    await runMigrations(db.url);
    const journal = await journalOf(db.url);
    await runMigrations(db.url);
    expect(await journalOf(db.url)).toEqual(journal);
    expect(journal).toHaveLength(journalTags().length);
  });

  it("bring a database migrated with 0000_init alone (production before INV-2) up to the full schema", async () => {
    const [upgraded, fresh] = await Promise.all([emptyDatabase(), emptyDatabase()]);
    const squashOnly = firstMigrations(migrationsFolder(), 1);
    try {
      await runMigrations(upgraded.url, squashOnly.folder);
    } finally {
      squashOnly.remove();
    }
    expect(await journalOf(upgraded.url)).toHaveLength(1);
    await runMigrations(upgraded.url);
    await runMigrations(fresh.url);
    expect(await journalOf(upgraded.url)).toHaveLength(journalTags().length);
    expect(await schemaOf(upgraded.url)).toEqual(await schemaOf(fresh.url));
  });
});
