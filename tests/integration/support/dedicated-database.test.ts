import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { adminUrl, createTestDatabase } from "../../support/test-database";
import { dedicatedDatabase, releaseDatabase } from "./dedicated-database";

/**
 * FIX-37: a dedicated database is dropped even when closing its clients
 * throws (a leaked database per failing run otherwise piles up until the
 * owning pid is gone), and a dedicated database scoped to a describe block
 * hands DATABASE_URL back to the file's own value afterwards.
 *
 * FIX-39: the helper hands back DATABASE_URL only, so every file using it that
 * stubs any other variable undoes its own stubs in an afterAll.
 *
 * FIX-41: the helper leaves no stub of DATABASE_URL behind, whichever of its
 * teardown and a file's own vi.unstubAllEnvs() runs first.
 */

async function exists(name: string): Promise<boolean> {
  const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
  try {
    const rows = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_database WHERE datname = ${name}`;
    return rows[0]!.n > 0;
  } finally {
    await admin.end();
  }
}

/** True when `source` uses dedicatedDatabase and stubs a variable other than DATABASE_URL without an afterAll that unstubs every variable. */
function leavesStubs(source: string): boolean {
  if (!/\bdedicatedDatabase\(\)/.test(source)) return false;
  const stubbed = [...source.matchAll(/vi\.stubEnv\(\s*["'`]([A-Z0-9_]+)["'`]/g)].map((m) => m[1]);
  if (!stubbed.some((name) => name !== "DATABASE_URL")) return false;
  return !/afterAll\(\s*(?:async\s*)?\(\)\s*=>\s*(?:\{\s*)?vi\.unstubAllEnvs\(\)/.test(source);
}

describe("files using dedicatedDatabase", () => {
  it("undo their own stubs of other variables: the helper hands back DATABASE_URL only", () => {
    const root = join(process.cwd(), "tests", "integration");
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".test.ts"))
      .map((entry) => join(entry.parentPath, entry.name));
    const users = files.filter((path) => /\bdedicatedDatabase\(\)/.test(readFileSync(path, "utf8")));
    expect(users.length, "the scan finds the helper's users").toBeGreaterThanOrEqual(3);
    expect(files.filter((path) => leavesStubs(readFileSync(path, "utf8"))).map((path) => relative(root, path))).toEqual([]);
  });

  it("the check is not blind: a stub left behind is reported, DATABASE_URL alone or an unstub hook is not", () => {
    const uses = "const testDb = dedicatedDatabase();\n";
    const stub = 'vi.stubEnv("STEADUM_ALLOWED_EMAILS", email);\n';
    expect(leavesStubs(uses + stub)).toBe(true);
    expect(leavesStubs(uses + stub + "afterEach(() => vi.unstubAllEnvs());\n")).toBe(true);
    expect(leavesStubs(uses + 'vi.stubEnv("DATABASE_URL", url);\n')).toBe(false);
    expect(leavesStubs(stub)).toBe(false);
    expect(leavesStubs(uses + stub + "afterAll(() => vi.unstubAllEnvs());\n")).toBe(false);
    expect(leavesStubs(uses + stub + "afterAll(async () => {\n  vi.unstubAllEnvs();\n});\n")).toBe(false);
  });
});

describe("releaseDatabase", () => {
  it("drops the database when closing a client throws, and rethrows that error", async () => {
    const database = await createTestDatabase({ afterMigrate: async () => undefined });
    expect(await exists(database.name), "the database exists before the release").toBe(true);
    const closed = vi.fn(async () => undefined);
    const failure = new Error("client end failed");

    await expect(releaseDatabase(database, [async () => Promise.reject(failure), closed])).rejects.toBe(failure);
    expect(closed, "the other clients are still closed").toHaveBeenCalledOnce();
    expect(await exists(database.name)).toBe(false);
  });

  it("closes every client before it drops, and reports both errors when the drop fails too", async () => {
    const order: string[] = [];
    const closeFailure = new Error("close failed");
    const dropFailure = new Error("drop failed");
    const database = {
      name: "unused",
      url: "postgres://unused",
      drop: async () => {
        order.push("drop");
        throw dropFailure;
      },
    };
    const released = releaseDatabase(database, [
      async () => {
        order.push("close a");
        throw closeFailure;
      },
      async () => {
        order.push("close b");
      },
    ]);
    const error = await released.then(() => undefined, (reason: unknown) => reason);
    expect(order).toEqual(["close a", "close b", "drop"]);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([closeFailure, dropFailure]);
  });
});

describe("dedicatedDatabase in a describe block", () => {
  const OUTER = "postgres://outer.invalid/the-file-s-own";

  beforeAll(() => {
    vi.stubEnv("DATABASE_URL", OUTER);
  });
  afterAll(() => vi.unstubAllEnvs());

  describe("inside", () => {
    const testDb = dedicatedDatabase();

    it("points DATABASE_URL at its own database", () => {
      expect(process.env.DATABASE_URL).toBe(testDb.url());
      expect(testDb.url()).not.toBe(OUTER);
    });
  });

  it("hands DATABASE_URL back to the file's value afterwards", () => {
    expect(process.env.DATABASE_URL).toBe(OUTER);
  });
});

describe("dedicatedDatabase and a file's own vi.unstubAllEnvs()", () => {
  const LATER = "postgres://later.invalid/set-after-the-block";
  let dedicatedUrl: string | undefined;

  describe("unstub registered after the helper (so it runs first)", () => {
    const testDb = dedicatedDatabase();
    afterAll(() => vi.unstubAllEnvs());

    it("keeps its own database through an unstub inside the block (an afterEach unstub, say)", () => {
      dedicatedUrl = testDb.url();
      vi.unstubAllEnvs();
      expect(process.env.DATABASE_URL).toBe(dedicatedUrl);
    });
  });

  it("leaves no stub behind: a later vi.unstubAllEnvs() does not put an old DATABASE_URL back", () => {
    const current = process.env.DATABASE_URL;
    expect(dedicatedUrl, "the block ran").toBeDefined();
    expect(current, "DATABASE_URL was handed back").not.toBe(dedicatedUrl);
    // Written directly, as a stub-free value: only a stub left by the helper would make unstubAllEnvs() change it.
    process.env.DATABASE_URL = LATER;
    try {
      vi.unstubAllEnvs();
      expect(process.env.DATABASE_URL).toBe(LATER);
    } finally {
      if (current === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = current;
    }
  });
});
