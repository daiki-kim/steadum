import { afterAll, beforeAll, vi } from "vitest";

import { closeAllDbClients, createDbClient, type Database, type DbClient } from "@/server/db/client";

import { createTestDatabase, type TestDatabase } from "../../support/test-database";

/**
 * A database of this test file's own, for tests whose subject is global
 * housekeeping (a purge or sweep over every row of a table).
 *
 * Integration files share one database per run and run in parallel
 * (tests/support/db.ts), so a statement that deletes other owners' rows (the
 * invite purge every sign-in runs, say) deletes this file's fixtures at any
 * moment, and a file that asserts such a statement ran cannot tell its own
 * call from another file's. Here no other file connects: the rows change only
 * when this file changes them.
 *
 * Registers the hooks itself: creates and migrates the database before the
 * file's tests, points DATABASE_URL (the routes' database) at it, and closes
 * every client and drops it afterwards. Call once, at the top level of a file.
 */
export function dedicatedDatabase(): { db: () => Database; url: () => string } {
  let database: TestDatabase | undefined;
  let client: DbClient | undefined;

  beforeAll(async () => {
    database = await createTestDatabase();
    client = createDbClient(database.url, { max: 4 });
    vi.stubEnv("DATABASE_URL", database.url);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client?.sql.end({ timeout: 5 });
    await closeAllDbClients();
    await database?.drop();
  });

  const ready = () => {
    if (!database || !client) throw new Error("dedicatedDatabase: the database is created in beforeAll; read it inside a test or hook");
    return { database, client };
  };
  return { db: () => ready().client.db, url: () => ready().database.url };
}
