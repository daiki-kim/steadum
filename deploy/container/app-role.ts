import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

import postgres from "postgres";

import { databaseNameFromUrl } from "./database-url";

/**
 * The application's database role (SEC-3). The app connects as a LOGIN role
 * that is not a superuser and holds only DML rights (SELECT, INSERT, UPDATE,
 * DELETE) on the tables of the `public` schema; it owns nothing, so it cannot
 * create, alter, drop or truncate anything. Migrations, the seed and backups
 * keep the superuser. Run by bootstrap (connected as the superuser) on every
 * container start, so it also repairs an existing role: attributes, password,
 * settings, memberships, ownership and grants are all reset to the state below.
 */

const ROLE = /^[a-z_][a-z0-9_]*$/;
/**
 * Same strength rule as SESSION_SECRET (SEC-6): 32 random bytes as hex
 * (64 digits) or base64url (43 characters). Only URL-safe characters, because
 * compose interpolates the password into DATABASE_URL.
 */
const HEX_DIGITS = /^[0-9a-fA-F]+$/;
const HEX_PASSWORD = /^[0-9a-fA-F]{64,}$/;
const BASE64URL_PASSWORD = /^[A-Za-z0-9_-]{43,}$/;
const MIN_DISTINCT_CHARACTERS = 10;
/** Values committed or documented somewhere (env.example, the dev compose file): never secret. */
const KNOWN_PLACEHOLDERS = new Set(["replace-through-secret-provisioning", "steadum-local-only"]);

export type AppRole = { name: string; password: string };

function credentials(url: string): { user: string; password: string } | null {
  try {
    const parsed = new URL(url);
    return { user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password) };
  } catch {
    return null;
  }
}

function databaseProblem(url: string, variable: string): string | null {
  try {
    databaseNameFromUrl(url);
    return null;
  } catch {
    return `${variable} must be a postgres URL naming a database made of [a-z0-9_]`;
  }
}

/** Why `password` cannot be the app role's password, or null. Never quotes the value. */
export function appPasswordProblem(password: string): string | null {
  const hint = "the app's database password (POSTGRES_APP_PASSWORD)";
  if (password === "") return `${hint} is not set`;
  if (KNOWN_PLACEHOLDERS.has(password)) return `${hint} is a placeholder or a development value`;
  if (HEX_DIGITS.test(password) ? !HEX_PASSWORD.test(password) : !BASE64URL_PASSWORD.test(password)) {
    return `${hint} must be at least 32 random bytes as hex or base64url (e.g. \`openssl rand -hex 32\`)`;
  }
  if (new Set(password).size < MIN_DISTINCT_CHARACTERS) return `${hint} is not random enough`;
  return null;
}

/**
 * Everything about the two URLs that can be checked without a connection:
 * run before bootstrap touches the database. `adminUrl` is
 * BOOTSTRAP_DATABASE_URL (the superuser), `appUrl` the app's DATABASE_URL.
 * The problems never quote a password.
 */
export function appRoleProblems(adminUrl: string, appUrl: string): string[] {
  const problems: string[] = [];
  const admin = credentials(adminUrl);
  const app = credentials(appUrl);
  for (const [url, variable] of [[adminUrl, "BOOTSTRAP_DATABASE_URL"], [appUrl, "DATABASE_URL"]] as const) {
    const problem = databaseProblem(url, variable);
    if (problem) problems.push(problem);
  }
  if (!admin || !app) return problems;
  if (problems.length === 0 && databaseNameFromUrl(adminUrl) !== databaseNameFromUrl(appUrl)) {
    problems.push("DATABASE_URL and BOOTSTRAP_DATABASE_URL must name the same database");
  }
  if (!ROLE.test(app.user)) problems.push("DATABASE_URL must name a role made of [a-z0-9_]");
  else if (app.user === admin.user) {
    problems.push("DATABASE_URL must use a different role from BOOTSTRAP_DATABASE_URL (the superuser)");
  }
  const password = appPasswordProblem(app.password);
  if (password) problems.push(password);
  else if (app.password === admin.password) {
    problems.push("POSTGRES_APP_PASSWORD must differ from POSTGRES_PASSWORD");
  }
  return problems;
}

/** Throws with every problem of `appRoleProblems`. */
export function assertAppRoleUrls(adminUrl: string, appUrl: string): void {
  const problems = appRoleProblems(adminUrl, appUrl);
  if (problems.length > 0) throw new Error(problems.join("; "));
}

/** The role and password the app's DATABASE_URL connects with (validate first with appRoleProblems). */
export function appRoleFromUrl(url: string): AppRole {
  const parsed = credentials(url);
  if (!parsed || !ROLE.test(parsed.user)) throw new Error("DATABASE_URL must name a role made of [a-z0-9_]");
  const problem = appPasswordProblem(parsed.password);
  if (problem) throw new Error(problem);
  return { name: parsed.user, password: parsed.password };
}

/**
 * The SCRAM-SHA-256 verifier Postgres stores for `password` (RFC 5802/7677,
 * the format of pg_authid.rolpassword). Computed here so the plaintext never
 * reaches the server, its statement log or pg_stat_activity. The password is
 * ASCII only (appPasswordProblem), where SASLprep is the identity.
 */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/**
 * REVOKE ALL ON DATABASE `name` FROM PUBLIC and the app role, unless neither
 * holds anything there already (so a cluster shared by parallel test runs
 * rarely updates the same pg_database row twice at once). A concurrent update
 * of the row ("tuple concurrently updated") is retried.
 */
async function revokePublic(tx: postgres.TransactionSql, name: string, role: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const [row] = await tx<{ dirty: boolean }[]>`
      SELECT d.datacl IS NULL OR EXISTS (
        SELECT 1 FROM aclexplode(d.datacl) a
        WHERE a.grantee = 0 OR a.grantee = (SELECT oid FROM pg_roles WHERE rolname = ${role})
      ) AS dirty
      FROM pg_database d WHERE d.datname = ${name}
    `;
    if (!row?.dirty) return;
    await tx.unsafe("SAVEPOINT revoke_public");
    try {
      await tx.unsafe(`REVOKE ALL ON DATABASE "${name}" FROM PUBLIC, "${role}"`);
      await tx.unsafe("RELEASE SAVEPOINT revoke_public");
      return;
    } catch (error) {
      await tx.unsafe("ROLLBACK TO SAVEPOINT revoke_public");
      if ((error as { code?: string }).code !== "XX000" || attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

const ATTRIBUTES = "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT";
const DML = "SELECT, INSERT, UPDATE, DELETE";

/**
 * Creates or repairs the app role named by `appUrl` and grants it DML on the
 * database both URLs name. `adminUrl` must connect as a superuser (the owner
 * of the tables). Idempotent.
 */
export async function ensureAppRole(adminUrl: string, appUrl: string): Promise<void> {
  assertAppRoleUrls(adminUrl, appUrl);
  const database = databaseNameFromUrl(adminUrl);
  const role = appRoleFromUrl(appUrl);
  const sql = postgres(adminUrl, { max: 1, onnotice: () => undefined });
  try {
    await sql.begin(async (tx) => {
      // Serializes bootstraps on this database (advisory locks are per
      // database). A CREATE ROLE racing from another database is handled below.
      await tx`SELECT pg_advisory_xact_lock(hashtext('steadum.ensure_app_role'))`;
      const [me] = await tx<{ name: string; superuser: boolean }[]>`
        SELECT current_user AS name, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user
      `;
      if (!me?.superuser) throw new Error("bootstrap must connect as a superuser to manage the app role");
      if (me.name === role.name) {
        throw new Error("DATABASE_URL must use a different role from BOOTSTRAP_DATABASE_URL (the superuser)");
      }
      const admin = `"${me.name}"`;
      const app = `"${role.name}"`;
      const db = `"${database}"`;
      // A verifier is all base64 and `$:`, so it never needs escaping.
      const options = `${ATTRIBUTES} CONNECTION LIMIT 20 VALID UNTIL 'infinity' PASSWORD '${scramVerifier(role.password)}'`;

      const exists = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${role.name}`;
      if (exists.length === 0) {
        await tx.unsafe("SAVEPOINT create_role");
        try {
          await tx.unsafe(`CREATE ROLE ${app} ${options}`);
        } catch (error) {
          // Created by a bootstrap on another database in the meantime.
          if ((error as { code?: string }).code !== "42710") throw error;
          await tx.unsafe("ROLLBACK TO SAVEPOINT create_role");
        }
      }
      await tx.unsafe(`ALTER ROLE ${app} WITH ${options}`);

      // Settings (search_path, role, session_authorization, ...) set for the
      // role, globally or in any database.
      const settings = await tx<{ datname: string | null }[]>`
        SELECT d.datname FROM pg_db_role_setting s
        JOIN pg_roles r ON r.oid = s.setrole
        LEFT JOIN pg_database d ON d.oid = s.setdatabase
        WHERE r.rolname = ${role.name}
      `;
      for (const { datname } of settings) {
        await tx.unsafe(datname === null ? `ALTER ROLE ${app} RESET ALL` : `ALTER ROLE ${app} IN DATABASE "${datname}" RESET ALL`);
      }

      // No way back to more rights: no role memberships (whoever granted
      // them), no owned objects.
      const memberships = await tx<{ name: string; grantor: string }[]>`
        SELECT g.rolname AS name, gr.rolname AS grantor FROM pg_auth_members m
        JOIN pg_roles g ON g.oid = m.roleid
        JOIN pg_roles u ON u.oid = m.member
        JOIN pg_roles gr ON gr.oid = m.grantor
        WHERE u.rolname = ${role.name}
      `;
      for (const { name, grantor } of memberships) {
        await tx.unsafe(`REVOKE "${name}" FROM ${app} GRANTED BY "${grantor}" CASCADE`);
      }
      const [left] = await tx<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member
        WHERE u.rolname = ${role.name}
      `;
      if (left?.count !== 0) throw new Error("could not revoke every role membership of the app role");
      await tx.unsafe(`REASSIGN OWNED BY ${app} TO ${admin}`);

      // Databases: CONNECT to its own only. PUBLIC keeps no CONNECT or
      // TEMPORARY on it nor on the databases every cluster has (postgres,
      // template1), so the role can neither connect there nor create
      // temporary tables; superusers are not affected. Other databases on the
      // cluster (production: only the legacy `steadum` until it is dropped,
      // release.md §6.5) are left alone: their tables grant nothing to PUBLIC.
      for (const name of [database, "postgres", "template1"]) {
        await revokePublic(tx, name, role.name);
      }
      await tx.unsafe(`GRANT CONNECT ON DATABASE ${db} TO ${app}`);
      // Schema: usage only; nobody but the owner creates objects in it.
      await tx.unsafe(`REVOKE ALL ON SCHEMA public FROM PUBLIC, ${app}`);
      await tx.unsafe(`GRANT USAGE ON SCHEMA public TO ${app}`);
      // Existing tables and sequences: exactly DML.
      await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${app}`);
      await tx.unsafe(`GRANT ${DML} ON ALL TABLES IN SCHEMA public TO ${app}`);
      await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${app}`);
      await tx.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${app}`);
      // Tables and sequences later migrations create (as the superuser).
      await tx.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE ${admin} IN SCHEMA public GRANT ${DML} ON TABLES TO ${app}`);
      await tx.unsafe(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${admin} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${app}`,
      );
    });
  } finally {
    await sql.end();
  }
}
