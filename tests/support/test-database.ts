import { randomBytes } from "node:crypto";

import postgres from "postgres";

import { ensureAppRole } from "../../deploy/container/app-role";
import { runMigrations } from "@/server/db/migrate";
import { runSeed } from "@/server/db/seed";

/**
 * Per-run throwaway databases for integration tests and E2E.
 *
 * Every run gets its own database named `steadum_t_<pid>_<rand>` on the shared
 * local Postgres, so several worktrees can run `make verify` at the same time
 * without seeing each other's rows. The database is dropped on teardown; if a
 * run is killed before teardown, the next run sweeps databases whose owning
 * pid is no longer alive.
 */

export const TEST_DB_PREFIX = "steadum_t_";

const DEFAULT_ADMIN_URL =
  "postgres://steadum:steadum-local-only@127.0.0.1:5432/postgres";

export function adminUrl(): string {
  return process.env.DATABASE_ADMIN_URL ?? DEFAULT_ADMIN_URL;
}

export function testDatabaseName(pid: number = process.pid): string {
  return `${TEST_DB_PREFIX}${pid}_${randomBytes(4).toString("hex")}`;
}

/** Returns the owning pid encoded in a test database name, or null if the name is not one of ours. */
export function pidFromTestDatabaseName(name: string): number | null {
  const match = /^steadum_t_(\d+)_[0-9a-f]+$/.exec(name);
  return match ? Number(match[1]) : null;
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function quoteIdent(name: string): string {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`refusing to quote unexpected identifier: ${name}`);
  }
  return `"${name}"`;
}

async function dropDatabase(admin: postgres.Sql, name: string): Promise<void> {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
}

async function sweepStaleDatabases(admin: postgres.Sql): Promise<void> {
  const rows = await admin<{ datname: string }[]>`
    SELECT datname FROM pg_database WHERE datname LIKE ${TEST_DB_PREFIX + "%"}
  `;
  for (const { datname } of rows) {
    const pid = pidFromTestDatabaseName(datname);
    if (pid !== null && pid !== process.pid && !isPidAlive(pid)) {
      await dropDatabase(admin, datname).catch(() => undefined);
    }
  }
  // Test app roles (createTestAppRole) carry the same pid-encoded names. A
  // role is dropped only once the databases granting it rights are gone.
  const roles = await admin<{ rolname: string }[]>`
    SELECT rolname FROM pg_roles WHERE rolname LIKE ${TEST_DB_PREFIX + "%"}
  `;
  for (const { rolname } of roles) {
    const pid = pidFromTestDatabaseName(rolname);
    if (pid !== null && pid !== process.pid && !isPidAlive(pid)) {
      await admin.unsafe(`DROP ROLE IF EXISTS ${quoteIdent(rolname)}`).catch(() => undefined);
    }
  }
}

/** `url` with the given role and password (same host, port and database). */
export function withCredentials(url: string, role: string, password: string): string {
  const parsed = new URL(url);
  parsed.username = role;
  parsed.password = password;
  return parsed.toString();
}

export type TestAppRole = {
  name: string;
  /** The test database's URL, connecting as this role. */
  url: string;
  /** Drops the role; call after the databases it has rights on are dropped. */
  drop: () => Promise<void>;
};

/**
 * A DML-only app role (deploy/container/app-role.ts, as production's
 * steadum_app) on the database of `databaseUrl`, named like a test database
 * so a killed run's role is swept by the next run.
 */
export async function createTestAppRole(databaseUrl: string): Promise<TestAppRole> {
  const name = testDatabaseName();
  const url = withCredentials(databaseUrl, name, randomBytes(32).toString("hex"));
  await ensureAppRole(databaseUrl, url);
  return {
    name,
    url,
    drop: async () => {
      const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
      try {
        await admin.unsafe(`DROP ROLE IF EXISTS ${quoteIdent(name)}`);
      } finally {
        await admin.end();
      }
    },
  };
}

export type TestDatabase = {
  name: string;
  url: string;
  drop: () => Promise<void>;
};

export type CreateTestDatabaseOptions = {
  /**
   * Runs against the new database after migrations, before it is handed out.
   * Defaults to the shared seed (`runSeed`), so tests see the same reference
   * data as `make up`. Pass your own to add fixtures on top.
   */
  afterMigrate?: (url: string) => Promise<void>;
};

export async function createTestDatabase(options: CreateTestDatabaseOptions = {}): Promise<TestDatabase> {
  const afterMigrate = options.afterMigrate ?? runSeed;
  const base = adminUrl();
  const admin = postgres(base, { max: 1, onnotice: () => undefined });
  const name = testDatabaseName();
  try {
    await sweepStaleDatabases(admin);
    await admin.unsafe(`CREATE DATABASE ${quoteIdent(name)}`);
  } finally {
    await admin.end();
  }

  const url = withDatabase(base, name);
  const drop = async () => {
    const cleanup = postgres(base, { max: 1, onnotice: () => undefined });
    try {
      await dropDatabase(cleanup, name);
    } finally {
      await cleanup.end();
    }
  };

  try {
    await runMigrations(url);
    await afterMigrate(url);
  } catch (error) {
    await drop().catch(() => undefined);
    throw error;
  }

  return { name, url, drop };
}
