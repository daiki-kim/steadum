import postgres from "postgres";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { adminUrl, createTestDatabase } from "../../support/test-database";
import { dedicatedDatabase, releaseDatabase } from "./dedicated-database";

/**
 * FIX-37: a dedicated database is dropped even when closing its clients
 * throws (a leaked database per failing run otherwise piles up until the
 * owning pid is gone), and a dedicated database scoped to a describe block
 * hands DATABASE_URL back to the file's own value afterwards.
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
