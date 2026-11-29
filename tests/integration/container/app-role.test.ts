// SEC-3: the app connects as a DML-only role that is not a superuser.
// deploy/container/app-role.ts creates or repairs it from bootstrap.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appPasswordProblem, appRoleProblems, ensureAppRole, scramVerifier } from "../../../deploy/container/app-role";
import { bootstrap } from "../../../deploy/container/bootstrap";
import { buildBootstrap } from "../../../deploy/container/build-bootstrap.mjs";
import { adminUrl, testDatabaseName, withCredentials } from "../../support/test-database";

const run = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, "../../..");
const PASSWORD = randomBytes(32).toString("hex");
const OTHER_PASSWORD = randomBytes(32).toString("base64url");
const SESSION_SECRET = randomBytes(32).toString("hex");

function urlFor(name: string): string {
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

const databases: string[] = [];
const roles: string[] = [];

function fresh() {
  const database = testDatabaseName();
  const role = testDatabaseName();
  databases.push(database);
  roles.push(role);
  const admin = urlFor(database);
  return { database, role, admin, app: withCredentials(admin, role, PASSWORD) };
}

async function withSql<T>(url: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

/** The SQLSTATE `statement` fails with as the given URL's role, or "ok". */
async function outcome(url: string, statement: string): Promise<string> {
  return withSql(url, async (sql) => {
    try {
      await sql.unsafe(statement);
      return "ok";
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  });
}

async function roleRow(name: string) {
  return withSql(adminUrl(), async (sql) => {
    const [row] = await sql<
      {
        super: boolean;
        createdb: boolean;
        createrole: boolean;
        replication: boolean;
        bypassrls: boolean;
        login: boolean;
        memberships: number;
        settings: number;
        expires: boolean;
        scram: boolean;
      }[]
    >`
      SELECT rolsuper AS super, rolcreatedb AS createdb, rolcreaterole AS createrole,
             rolreplication AS replication, rolbypassrls AS bypassrls, rolcanlogin AS login,
             (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS memberships,
             (SELECT count(*)::int FROM pg_db_role_setting WHERE setrole = r.oid) AS settings,
             (rolvaliduntil IS NOT NULL AND rolvaliduntil <> 'infinity') AS expires,
             (rolpassword LIKE 'SCRAM-SHA-256$4096:%') AS scram
      FROM pg_authid r WHERE rolname = ${name}
    `;
    return row;
  });
}

afterAll(async () => {
  await withSql(adminUrl(), async (sql) => {
    for (const name of databases) await sql.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    for (const name of roles) await sql.unsafe(`DROP ROLE IF EXISTS "${name}"`);
  });
});

describe("appPasswordProblem / appRoleProblems (checked before the database is touched)", () => {
  const admin = `postgres://steadum:${randomBytes(12).toString("hex")}@db:5432/steadum_v2`;
  const app = (password: string, role = "steadum_app", database = "steadum_v2") =>
    `postgres://${role}:${encodeURIComponent(password)}@db:5432/${database}`;

  it("accepts 32 random bytes as hex or base64url", () => {
    expect(appPasswordProblem(PASSWORD)).toBeNull();
    expect(appPasswordProblem(OTHER_PASSWORD)).toBeNull();
    expect(appRoleProblems(admin, app(PASSWORD))).toEqual([]);
  });

  it.each([
    ["unset", "", /is not set/],
    ["the env.example placeholder", "replace-through-secret-provisioning", /placeholder/],
    ["the local development password", "steadum-local-only", /placeholder/],
    ["fewer than 32 bytes of hex", randomBytes(31).toString("hex"), /at least 32 random bytes/],
    ["a typed pattern", "ab".repeat(32), /not random enough/],
    ["characters that need URL escaping", `${randomBytes(32).toString("base64url")}@/`, /at least 32 random bytes/],
  ])("rejects %s", (_label, password, reason) => {
    expect(appPasswordProblem(password)).toMatch(reason);
    const problems = appRoleProblems(admin, app(password));
    expect(problems.join("\n")).toMatch(reason);
    if (password) expect(problems.join("\n")).not.toContain(password);
  });

  it("rejects the superuser's password", () => {
    const password = randomBytes(32).toString("hex");
    expect(appRoleProblems(`postgres://steadum:${password}@db:5432/steadum_v2`, app(password))).toEqual([
      "POSTGRES_APP_PASSWORD must differ from POSTGRES_PASSWORD",
    ]);
  });

  it("rejects the superuser's role, a quoted role and another database", () => {
    expect(appRoleProblems(admin, app(PASSWORD, "steadum")).join()).toMatch(/different role/);
    expect(appRoleProblems(admin, app(PASSWORD, "Steadum%22x")).join()).toMatch(/role made of/);
    expect(appRoleProblems(admin, app(PASSWORD, "steadum_app", "steadum_other")).join()).toMatch(/same database/);
  });

  it("computes the verifier Postgres stores (RFC 7677 test vector)", () => {
    // RFC 7677 §3: user "user", password "pencil", salt W22ZaJ0SNY7soEsUEjb6gQ==, 4096 iterations.
    const verifier = scramVerifier("pencil", Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64"));
    expect(verifier).toBe(
      "SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=",
    );
  });
});

describe("bootstrap with an app role (production)", () => {
  const db = fresh();

  beforeAll(async () => {
    await bootstrap(db.admin, db.app);
  }, 60_000);

  it("creates a login role that is not a superuser and has no other attributes or memberships", async () => {
    expect(await roleRow(db.role)).toEqual({
      super: false,
      createdb: false,
      createrole: false,
      replication: false,
      bypassrls: false,
      login: true,
      memberships: 0,
      settings: 0,
      expires: false,
      scram: true,
    });
    // And from the app's own connection.
    const [me] = await withSql(db.app, (sql) => sql<{ super: boolean }[]>`
      SELECT rolsuper AS super FROM pg_roles WHERE rolname = current_user
    `);
    expect(me).toEqual({ super: false });
  });

  it("can read and write the app's tables", async () => {
    expect(await outcome(db.app, "SELECT count(*) FROM exercises")).toBe("ok");
    const id = "00000000-0000-4000-8000-0000000000a1";
    expect(
      await outcome(db.app, `INSERT INTO users (id, google_sub) VALUES ('${id}', 'sec3-sub')`),
    ).toBe("ok");
    expect(await outcome(db.app, `UPDATE users SET google_sub = 'sec3-sub-b' WHERE id = '${id}'`)).toBe("ok");
    expect(await outcome(db.app, `SELECT id FROM users WHERE id = '${id}' FOR UPDATE`)).toBe("ok");
    expect(await outcome(db.app, `DELETE FROM users WHERE id = '${id}'`)).toBe("ok");
  });

  it.each([
    ["CREATE TABLE", "CREATE TABLE sec3_probe (id int)"],
    ["CREATE TEMP TABLE", "CREATE TEMP TABLE sec3_probe (id int)"],
    ["CREATE SCHEMA", "CREATE SCHEMA sec3_probe"],
    ["ALTER TABLE", "ALTER TABLE users ADD COLUMN sec3_probe int"],
    ["DROP TABLE", "DROP TABLE exercises CASCADE"],
    ["TRUNCATE", "TRUNCATE exercises CASCADE"],
    ["CREATE INDEX", "CREATE INDEX sec3_probe ON users (created_at)"],
    ["reading the migration journal", "SELECT * FROM drizzle.__drizzle_migrations"],
    ["COPY ... PROGRAM", "COPY (SELECT 1) TO PROGRAM 'true'"],
    ["SET ROLE to the superuser", `SET ROLE "${new URL(adminUrl()).username}"`],
  ])("cannot run %s (42501)", async (_label, statement) => {
    expect(await outcome(db.app, statement)).toBe("42501");
  });

  it("cannot connect to the cluster's other standard databases", async () => {
    for (const other of ["postgres", "template1"]) {
      expect(await outcome(withCredentials(urlFor(other), db.role, PASSWORD), "SELECT 1")).toBe("42501");
    }
  });

  it("gets DML on tables a later migration creates (default privileges)", async () => {
    await withSql(db.admin, (sql) => sql`CREATE TABLE sec3_later (id int)`);
    expect(await outcome(db.app, "INSERT INTO sec3_later VALUES (1)")).toBe("ok");
    expect(await outcome(db.app, "SELECT * FROM sec3_later")).toBe("ok");
    expect(await outcome(db.app, "DROP TABLE sec3_later")).toBe("42501");
  });

  it("re-running is a no-op that keeps the grants, and updates the password", async () => {
    const rotated = withCredentials(db.admin, db.role, OTHER_PASSWORD);
    await bootstrap(db.admin, rotated);
    expect(await outcome(rotated, "SELECT count(*) FROM users")).toBe("ok");
    expect(await outcome(db.app, "SELECT 1")).toBe("28P01");
    await bootstrap(db.admin, db.app);
    expect(await outcome(db.app, "SELECT count(*) FROM users")).toBe("ok");
  }, 60_000);
});

describe("ensureAppRole on an existing volume", () => {
  it("repairs a role that already exists with too many rights", async () => {
    const db = fresh();
    const grantor = testDatabaseName();
    roles.push(grantor);
    await bootstrap(db.admin);
    const superuser = new URL(adminUrl()).username;
    await withSql(adminUrl(), async (sql) => {
      await sql.unsafe(`CREATE ROLE "${db.role}" LOGIN SUPERUSER CREATEDB CREATEROLE VALID UNTIL '2000-01-01' PASSWORD 'x'`);
      await sql.unsafe(`GRANT "${superuser}" TO "${db.role}"`);
      await sql.unsafe(`GRANT pg_read_all_data TO "${db.role}"`);
      // A membership granted by another role than the superuser.
      await sql.unsafe(`CREATE ROLE "${grantor}" NOLOGIN`);
      await sql.unsafe(`GRANT pg_write_all_data TO "${grantor}" WITH ADMIN OPTION`);
      await sql.unsafe(`GRANT pg_write_all_data TO "${db.role}" GRANTED BY "${grantor}"`);
      await sql.unsafe(`ALTER ROLE "${db.role}" SET search_path = pg_temp, public`);
      await sql.unsafe(`ALTER ROLE "${db.role}" IN DATABASE "${db.database}" SET statement_timeout = 1`);
    });
    await withSql(db.admin, async (sql) => {
      await sql.unsafe(`CREATE TABLE sec3_owned (id int)`);
      await sql.unsafe(`ALTER TABLE sec3_owned OWNER TO "${db.role}"`);
    });

    await ensureAppRole(db.admin, db.app);

    expect(await roleRow(db.role)).toMatchObject({
      super: false,
      createdb: false,
      createrole: false,
      memberships: 0,
      settings: 0,
      expires: false,
      scram: true,
    });
    expect(await outcome(db.app, "DROP TABLE sec3_owned")).toBe("42501");
    expect(await outcome(db.app, "SELECT * FROM sec3_owned")).toBe("ok");
    expect(await outcome(db.app, "CREATE TABLE sec3_probe (id int)")).toBe("42501");
    expect(await outcome(db.app, "SELECT * FROM drizzle.__drizzle_migrations")).toBe("42501");
  }, 60_000);

  it("refuses to make the superuser itself the app role", async () => {
    const db = fresh();
    await bootstrap(db.admin);
    const self = withCredentials(db.admin, new URL(adminUrl()).username, PASSWORD);
    await expect(ensureAppRole(db.admin, self)).rejects.toThrow(/different role/);
    // Checked before anything is created.
    await expect(bootstrap(urlFor(testDatabaseName()), self)).rejects.toThrow(/different role/);
  });

  it("refuses an app URL on another database", async () => {
    const db = fresh();
    const other = withCredentials(urlFor("steadum_other"), db.role, PASSWORD);
    await expect(ensureAppRole(db.admin, other)).rejects.toThrow(/same database/);
  });
});

describe("bundled bootstrap with BOOTSTRAP_DATABASE_URL (what the image runs)", () => {
  let dir: string;
  let bundle: string;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "steadum-bootstrap-role-"));
    bundle = path.join(dir, "bootstrap.mjs");
    await buildBootstrap(bundle);
    cpSync(path.join(repoRoot, "db/migrations"), path.join(dir, "migrations"), { recursive: true });
  }, 60_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function bundleEnv(db: ReturnType<typeof fresh>, overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      PATH: process.env.PATH ?? "",
      BOOTSTRAP_DATABASE_URL: db.admin,
      DATABASE_URL: db.app,
      MIGRATIONS_FOLDER: path.join(dir, "migrations"),
      SESSION_SECRET,
    };
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    return env;
  }

  async function databaseExists(name: string): Promise<boolean> {
    return withSql(adminUrl(), async (sql) => (await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`).length === 1);
  }

  async function roleExists(name: string): Promise<boolean> {
    return withSql(adminUrl(), async (sql) => (await sql`SELECT 1 FROM pg_roles WHERE rolname = ${name}`).length === 1);
  }

  it("migrates as the superuser and hands DATABASE_URL's role DML only", async () => {
    const db = fresh();
    const { stdout, stderr } = await run(process.execPath, [bundle], { cwd: dir, env: bundleEnv(db) });
    expect(stdout).toContain(`bootstrap: app role ${db.role} ready (DML only)`);
    expect(stdout).toContain("bootstrap: database ready");
    expect((await roleRow(db.role))?.super).toBe(false);
    expect(await outcome(db.app, "SELECT count(*) FROM exercises")).toBe("ok");
    expect(await outcome(db.app, "CREATE TABLE sec3_probe (id int)")).toBe("42501");
    // The password never reaches the log.
    expect(stdout + stderr).not.toContain(PASSWORD);
  }, 60_000);

  // Every refusal happens before the database is touched: nothing is
  // created, migrated or granted.
  it.each([
    ["an app password that is too short", (db: ReturnType<typeof fresh>) => ({ DATABASE_URL: withCredentials(db.admin, db.role, "short") }), /POSTGRES_APP_PASSWORD/, "short"],
    [
      "the env.example placeholder as the app password",
      (db: ReturnType<typeof fresh>) => ({ DATABASE_URL: withCredentials(db.admin, db.role, "replace-through-secret-provisioning") }),
      /POSTGRES_APP_PASSWORD\) is a placeholder/,
      "replace-through-secret-provisioning",
    ],
    [
      "the superuser's password as the app password",
      (db: ReturnType<typeof fresh>) => {
        const same = randomBytes(32).toString("hex");
        return {
          BOOTSTRAP_DATABASE_URL: withCredentials(db.admin, new URL(adminUrl()).username, same),
          DATABASE_URL: withCredentials(db.admin, db.role, same),
        };
      },
      /must differ from POSTGRES_PASSWORD/,
      undefined,
    ],
    [
      "the superuser as the app role",
      (db: ReturnType<typeof fresh>) => ({ DATABASE_URL: withCredentials(db.admin, new URL(adminUrl()).username, PASSWORD) }),
      /different role/,
      PASSWORD,
    ],
    [
      "an app URL on another database",
      (db: ReturnType<typeof fresh>) => ({ DATABASE_URL: withCredentials(urlFor(testDatabaseName()), db.role, PASSWORD) }),
      /same database/,
      PASSWORD,
    ],
    // SEC-6's gate must hold on the two-URL path too.
    ["the SESSION_SECRET placeholder", () => ({ SESSION_SECRET: "replace-through-secret-provisioning" }), /SESSION_SECRET is a placeholder/, undefined],
    ["no SESSION_SECRET", () => ({ SESSION_SECRET: undefined }), /SESSION_SECRET is not set/, undefined],
  ])("exits non-zero with %s and creates nothing", async (_label, override, reason, secret) => {
    const db = fresh();
    const failure = (await run(process.execPath, [bundle], { cwd: dir, env: bundleEnv(db, override(db)) }).then(
      () => null,
      (error: unknown) => error as { code: number; stdout: string; stderr: string },
    ))!;
    expect(failure).not.toBeNull();
    expect(failure.code).toBe(1);
    expect(failure.stderr).toMatch(reason);
    expect(failure.stdout).not.toContain("bootstrap: database");
    if (secret) expect(failure.stderr + failure.stdout).not.toContain(secret);
    expect(await databaseExists(db.database)).toBe(false);
    expect(await roleExists(db.role)).toBe(false);
  }, 60_000);
});
