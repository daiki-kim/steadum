import { afterAll, beforeAll } from "vitest";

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
 * tests, points DATABASE_URL (the routes' database) at it, and afterwards
 * hands DATABASE_URL back, closes every client and drops it. Call once, at the
 * top level of a file or of a describe block (then only that block's tests
 * use it; the file's other tests keep the run's shared database).
 *
 * DATABASE_URL is set and handed back directly, not through vi.stubEnv, so
 * the helper leaves no stub behind in whatever order the afterAll hooks run
 * (Vitest runs them last-registered first): a file's own
 * vi.unstubAllEnvs(), before or after this teardown, neither undoes the
 * dedicated URL early nor puts it back later (FIX-41). A variable that was
 * unset is deleted again, never set to the string "undefined". (A file that
 * stubs DATABASE_URL itself and unstubs inside the block still puts its own
 * original back: vi.unstubAllEnvs() restores every variable it recorded.)
 *
 * It restores DATABASE_URL only. A file that stubs any other variable undoes
 * those stubs itself, with its own afterAll(() => vi.unstubAllEnvs())
 * (dedicated-database.test.ts checks every file using it).
 */
export function dedicatedDatabase(): { db: () => Database; url: () => string } {
  let database: TestDatabase | undefined;
  let client: DbClient | undefined;
  let previousUrl: string | undefined;

  beforeAll(async () => {
    previousUrl = process.env.DATABASE_URL;
    database = await createTestDatabase();
    client = createDbClient(database.url, { max: 4 });
    process.env.DATABASE_URL = database.url;
  });

  afterAll(async () => {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    const own = client;
    await releaseDatabase(database, [async () => own?.sql.end({ timeout: 5 }), closeAllDbClients]);
  });

  const ready = () => {
    if (!database || !client) throw new Error("dedicatedDatabase: the database is created in beforeAll; read it inside a test or hook");
    return { database, client };
  };
  return { db: () => ready().client.db, url: () => ready().database.url };
}

/**
 * Runs every closer, then drops the database even when a closer threw (a
 * database left behind otherwise stays until a later run sweeps it). The
 * first closer error is rethrown; with a failed drop as well, both are.
 */
export async function releaseDatabase(database: TestDatabase | undefined, closers: Array<() => Promise<unknown>>): Promise<void> {
  const errors: unknown[] = [];
  for (const close of closers) {
    await close().catch((error: unknown) => errors.push(error));
  }
  await database?.drop().catch((error: unknown) => errors.push(error));
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "releaseDatabase: closing or dropping the database failed");
}
