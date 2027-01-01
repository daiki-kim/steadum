import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";

import { migrationsFolder } from "@/server/db/migrate";

import { adminUrl, testDatabaseName, type TestDatabase } from "../../support/test-database";

/** Helpers for tests that migrate a database from an earlier state. */

/**
 * db/migrations as it was before REL-2 squashed 0000–0003 into 0000_init
 * (the SQL files and the journal, copied verbatim from 889be6f).
 */
export const PRE_SQUASH_MIGRATIONS = fileURLToPath(new URL("./data/pre-squash-migrations", import.meta.url));

/** A new database with nothing in it, for migrating from an earlier state. */
export async function createEmptyDatabase(): Promise<TestDatabase> {
  const base = adminUrl();
  const name = testDatabaseName();
  const admin = postgres(base, { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const parsed = new URL(base);
  parsed.pathname = `/${name}`;
  return {
    name,
    url: parsed.toString(),
    drop: async () => {
      const cleanup = postgres(base, { max: 1, onnotice: () => undefined });
      try {
        await cleanup.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

/**
 * A migrations folder holding the migrations of db/migrations up to and
 * including `lastTag` (the real files as merged), in a temp folder named
 * after `prefix`.
 */
export function migrationsUpTo(lastTag: string, prefix: string): { folder: string; remove: () => void } {
  const source = migrationsFolder();
  const folder = mkdtempSync(path.join(tmpdir(), `${prefix}-migrations-`));
  const journal = JSON.parse(readFileSync(path.join(source, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (last < 0) throw new Error(`no migration ${lastTag}`);
  const entries = journal.entries.slice(0, last + 1);
  mkdirSync(path.join(folder, "meta"));
  writeFileSync(path.join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) cpSync(path.join(source, `${entry.tag}.sql`), path.join(folder, `${entry.tag}.sql`));
  return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
