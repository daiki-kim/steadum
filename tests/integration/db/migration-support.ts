import { fileURLToPath } from "node:url";

import postgres from "postgres";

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
