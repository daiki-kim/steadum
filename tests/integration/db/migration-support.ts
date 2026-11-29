import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import postgres from "postgres";

import { migrationsFolder } from "@/server/db/migrate";
import { adminUrl, testDatabaseName, type TestDatabase } from "../../support/test-database";

/** Helpers for tests that migrate a database from the state before one migration. */

/** A copy of db/migrations holding only the migrations before `tag`. */
export function migrationsBefore(tag: string, label: string): string {
  const source = migrationsFolder();
  const journal = JSON.parse(readFileSync(path.join(source, "meta/_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  if (index < 0) throw new Error(`migration ${tag} is not in the journal`);
  const dir = mkdtempSync(path.join(tmpdir(), `${label}-migrations-`));
  cpSync(path.join(source, "meta"), path.join(dir, "meta"), { recursive: true });
  for (const entry of journal.entries.slice(0, index)) cpSync(path.join(source, `${entry.tag}.sql`), path.join(dir, `${entry.tag}.sql`));
  writeFileSync(path.join(dir, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, index) }));
  return dir;
}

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
