import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { createTestDatabase } from "../support/test-database";
import { closeTestDb, getTestDb, uniqueTestEmail, uniqueTestId } from "../support/db";

afterAll(async () => {
  await closeTestDb();
});

describe("getTestDb", () => {
  it("returns a drizzle client bound to this run's database", async () => {
    const rows = await getTestDb().execute<{ name: string }>(sql`SELECT current_database() AS name`);
    expect(rows[0]?.name).toMatch(/^steadum_t_\d+_[0-9a-f]+$/);
  });

  it("returns the same client on repeated calls", () => {
    expect(getTestDb()).toBe(getTestDb());
  });
});

describe("unique test identifiers", () => {
  it("never collide across calls", () => {
    const ids = new Set(Array.from({ length: 100 }, () => uniqueTestId("owner")));
    expect(ids.size).toBe(100);
    expect([...ids][0]).toMatch(/^owner_[0-9a-f-]{36}$/);
  });

  it("produce valid unique e-mail addresses on a reserved domain", () => {
    const a = uniqueTestEmail();
    const b = uniqueTestEmail();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-z0-9_-]+@steadum\.invalid$/);
  });
});

describe("createTestDatabase afterMigrate hook", () => {
  it("runs after migrations against the new database, before it is handed out", async () => {
    const seen: string[] = [];
    const database = await createTestDatabase({
      afterMigrate: async (url) => {
        seen.push(url);
      },
    });
    try {
      expect(seen).toEqual([database.url]);
    } finally {
      await database.drop();
    }
  });
});
