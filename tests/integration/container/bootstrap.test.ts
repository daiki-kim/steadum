import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bootstrap, ensureDatabase } from "../../../deploy/container/bootstrap";
import { buildBootstrap } from "../../../deploy/container/build-bootstrap.mjs";
import { adminUrl, testDatabaseName } from "../../support/test-database";

const run = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, "../../..");

function urlFor(name: string): string {
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

const created: string[] = [];

function freshName(): string {
  const name = testDatabaseName();
  created.push(name);
  return name;
}

async function databaseExists(name: string): Promise<boolean> {
  const sql = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
  try {
    const rows = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    return rows.length === 1;
  } finally {
    await sql.end();
  }
}

async function catalogState(url: string) {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    const [row] = await sql<{ migrations: number; exercises: number; foods: number }[]>`
      SELECT (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS migrations,
             (SELECT count(*)::int FROM exercises WHERE owner_id IS NULL) AS exercises,
             (SELECT count(*)::int FROM foods WHERE owner_id IS NULL) AS foods
    `;
    return row!;
  } finally {
    await sql.end();
  }
}

afterAll(async () => {
  const sql = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
  try {
    for (const name of created) {
      await sql.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
  } finally {
    await sql.end();
  }
});

describe("ensureDatabase", () => {
  it("creates the target database when it is missing and is a no-op afterwards", async () => {
    const name = freshName();
    expect(await databaseExists(name)).toBe(false);

    expect(await ensureDatabase(urlFor(name))).toBe(true);
    expect(await databaseExists(name)).toBe(true);

    expect(await ensureDatabase(urlFor(name))).toBe(false);
    expect(await databaseExists(name)).toBe(true);
  });
});

describe("bootstrap", () => {
  it("creates, migrates and seeds a missing database, and re-running changes nothing", async () => {
    const url = urlFor(freshName());

    await bootstrap(url);
    const first = await catalogState(url);
    expect(first.migrations).toBeGreaterThan(0);
    expect(first.exercises).toBeGreaterThan(0);
    expect(first.foods).toBeGreaterThan(0);

    await bootstrap(url);
    expect(await catalogState(url)).toEqual(first);
  });
});

describe("bundled bootstrap (what the image runs)", () => {
  let dir: string;
  let bundle: string;

  beforeAll(async () => {
    // A directory with no node_modules and no sources: the bundle must carry
    // every dependency itself, and the migrations come from MIGRATIONS_FOLDER.
    dir = mkdtempSync(path.join(tmpdir(), "steadum-bootstrap-"));
    bundle = path.join(dir, "bootstrap.mjs");
    await buildBootstrap(bundle);
    cpSync(path.join(repoRoot, "db/migrations"), path.join(dir, "migrations"), { recursive: true });
  }, 60_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs from a bare directory with only the bundle and the migrations", async () => {
    const url = urlFor(freshName());
    const env = {
      NODE_ENV: "production" as const,
      PATH: process.env.PATH ?? "",
      DATABASE_URL: url,
      MIGRATIONS_FOLDER: path.join(dir, "migrations"),
      SESSION_SECRET: randomBytes(32).toString("hex"),
    };

    const { stdout } = await run(process.execPath, [bundle], { cwd: dir, env });
    expect(stdout).toContain("bootstrap: database ready");
    const state = await catalogState(url);
    expect(state.migrations).toBeGreaterThan(0);
    expect(state.exercises).toBeGreaterThan(0);

    await run(process.execPath, [bundle], { cwd: dir, env });
    expect(await catalogState(url)).toEqual(state);
  }, 60_000);

  it("exits non-zero without DATABASE_URL", async () => {
    await expect(
      run(process.execPath, [bundle], { cwd: dir, env: { NODE_ENV: "production", PATH: process.env.PATH ?? "", SESSION_SECRET: randomBytes(32).toString("hex") } }),
    ).rejects.toMatchObject({ code: 1 });
  });

  // SEC-6: the container refuses to start, before touching the database, with a SESSION_SECRET the server would reject.
  it.each([
    ["unset", undefined],
    ["the env.example placeholder", "replace-through-secret-provisioning"],
    ["the development value", "steadum-development-session-secret-not-for-production"],
    ["fewer than 32 bytes", randomBytes(16).toString("hex")],
  ])("exits non-zero with SESSION_SECRET %s and creates nothing", async (_label, secret) => {
    const name = freshName();
    const env: NodeJS.ProcessEnv = { NODE_ENV: "production", PATH: process.env.PATH ?? "", DATABASE_URL: urlFor(name), MIGRATIONS_FOLDER: path.join(dir, "migrations") };
    if (secret !== undefined) env.SESSION_SECRET = secret;
    const failure = (await run(process.execPath, [bundle], { cwd: dir, env }).then(
      () => null,
      (error: unknown) => error as { code: number; stdout: string; stderr: string },
    ))!;
    expect(failure).not.toBeNull();
    expect(failure.code).toBe(1);
    expect(failure.stderr).toMatch(/bootstrap: SESSION_SECRET/);
    if (secret) expect(failure.stderr + failure.stdout).not.toContain(secret);
    expect(await databaseExists(name)).toBe(false);
  });
});
