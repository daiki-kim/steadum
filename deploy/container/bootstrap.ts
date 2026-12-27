import postgres from "postgres";

import { adminEmailProblem, sessionSecretProblem } from "../../src/server/auth/config";
import { runMigrations } from "../../src/server/db/migrate";
import { runSeed } from "../../src/server/db/seed";

import { appRoleProblems, assertAppRoleUrls, ensureAppRole } from "./app-role";
import { databaseNameFromUrl, maintenanceUrl } from "./database-url";

export { databaseNameFromUrl, maintenanceUrl };

/**
 * Container start-up step, run before the Next.js server: make sure the
 * target database exists, apply pending drizzle migrations, then apply the
 * idempotent catalog seed. Production points the app at `steadum_v1`, which
 * starts empty. The postgres image's init scripts (POSTGRES_DB) create it on
 * an empty volume; it is created here too when it is missing on an existing
 * volume (e.g. after a restore set the old one aside).
 */

/** Creates the database named by `url` if it does not exist. Returns true when it was created. */
export async function ensureDatabase(url: string): Promise<boolean> {
  const name = databaseNameFromUrl(url);
  const sql = postgres(maintenanceUrl(url), { max: 1, onnotice: () => undefined });
  try {
    const rows = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (rows.length > 0) return false;
    try {
      await sql.unsafe(`CREATE DATABASE "${name}"`);
    } catch (error) {
      // Another starter created it between the check and the CREATE.
      if ((error as { code?: string }).code === "42P04") return false;
      throw error;
    }
    return true;
  } finally {
    await sql.end();
  }
}

/**
 * `adminUrl` connects as the superuser: it creates the database, applies the
 * migrations and the seed. When `appUrl` is given (production: the app's
 * DATABASE_URL), its role is created or repaired as the DML-only app role
 * (app-role.ts) after the migrations, so it is granted every current table.
 * Both URLs are validated before the database is touched.
 */
export async function bootstrap(adminUrl: string, appUrl?: string): Promise<void> {
  if (appUrl !== undefined) assertAppRoleUrls(adminUrl, appUrl);
  const created = await ensureDatabase(adminUrl);
  console.log(`bootstrap: database ${databaseNameFromUrl(adminUrl)} ${created ? "created" : "exists"}`);
  await runMigrations(adminUrl);
  console.log("bootstrap: migrations applied");
  await runSeed(adminUrl);
  console.log("bootstrap: seed applied");
  if (appUrl !== undefined) {
    await ensureAppRole(adminUrl, appUrl);
    console.log(`bootstrap: app role ${decodeURIComponent(new URL(appUrl).username)} ready (DML only)`);
  }
}

/**
 * Settings the server would otherwise only reject on its first request (SEC-6):
 * checked before anything else at start-up, so a container with a bad
 * `SESSION_SECRET` (unset, the env.example placeholder, the development value,
 * fewer than 32 random bytes) stops instead of serving, and so does a bad
 * pair of database URLs (SEC-3, app-role.ts). Returns the problems, which
 * never quote a value.
 */
export function startupProblems(env: Readonly<Record<string, string | undefined>>): string[] {
  const problems: string[] = [];
  if (!env.DATABASE_URL) problems.push("DATABASE_URL is not set");
  const secret = sessionSecretProblem(env.SESSION_SECRET);
  if (secret) problems.push(secret);
  // INV-2: one admin at most (spec 4.4).
  const admin = adminEmailProblem(env.STEADUM_ADMIN_EMAIL);
  if (admin) problems.push(admin);
  // SEC-3: with BOOTSTRAP_DATABASE_URL (production), DATABASE_URL is the
  // DML-only app role's; both URLs and the role's password are checked here.
  if (env.DATABASE_URL && env.BOOTSTRAP_DATABASE_URL) {
    problems.push(...appRoleProblems(env.BOOTSTRAP_DATABASE_URL, env.DATABASE_URL));
  }
  return problems;
}
