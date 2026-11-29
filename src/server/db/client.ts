import "server-only";

import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;

export type DbClient = {
  db: Database;
  sql: postgres.Sql;
};

export function createDbClient(url: string, options: postgres.Options<Record<string, never>> = {}): DbClient {
  const sql = postgres(url, {
    max: 10,
    connect_timeout: 5,
    idle_timeout: 30,
    onnotice: () => undefined,
    ...options,
  });
  return { sql, db: drizzle(sql, { schema }) };
}

// One pool per URL per process. Keyed by URL so tests (and the ready probe)
// observe the current DATABASE_URL instead of whatever the first caller saw.
const clients = new Map<string, DbClient>();

export function databaseUrl(): string | undefined {
  const url = process.env.DATABASE_URL;
  return url && url.length > 0 ? url : undefined;
}

export function getDbClient(url: string | undefined = databaseUrl()): DbClient {
  if (!url) throw new Error("DATABASE_URL is not set");
  let client = clients.get(url);
  if (!client) {
    client = createDbClient(url);
    clients.set(url, client);
  }
  return client;
}

export function getDb(): Database {
  return getDbClient().db;
}

/** Returns true when the configured database answers `SELECT 1`. Never throws. */
export async function pingDatabase(): Promise<boolean> {
  const url = databaseUrl();
  if (!url) return false;
  try {
    await getDbClient(url).sql`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function closeAllDbClients(): Promise<void> {
  const all = [...clients.values()];
  clients.clear();
  await Promise.all(all.map((client) => client.sql.end({ timeout: 5 })));
}
