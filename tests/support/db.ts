import { randomUUID } from "node:crypto";

import { inject } from "vitest";

import { createDbClient, type Database, type DbClient } from "@/server/db/client";

/**
 * Integration-test access to this run's database.
 *
 * All integration test files of one run share one database (created in
 * tests/integration/global-setup.ts), and files run in parallel. Tests must
 * therefore never assume an empty table: create your own owner/rows with
 * `uniqueTestId` / `uniqueTestEmail` and filter by them.
 */

let client: DbClient | undefined;

export function testDatabaseUrl(): string {
  return inject("databaseUrl");
}

export function getTestDb(): Database {
  client ??= createDbClient(testDatabaseUrl(), { max: 4 });
  return client.db;
}

export async function closeTestDb(): Promise<void> {
  const current = client;
  client = undefined;
  await current?.sql.end({ timeout: 5 });
}

/** A value unique across every test, file and concurrent run. */
export function uniqueTestId(label = "t"): string {
  return `${label}_${randomUUID()}`;
}

/** A unique address on the reserved `.invalid` TLD. */
export function uniqueTestEmail(label = "user"): string {
  return `${label}-${randomUUID()}@steadum.invalid`;
}
