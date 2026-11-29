import postgres from "postgres";
import { afterAll, afterEach, describe, expect, inject, it, vi } from "vitest";

import { GET as ready } from "@/app/api/v1/health/ready/route";
import { closeAllDbClients } from "@/server/db/client";

const databaseUrl = inject("databaseUrl");
const databaseName = inject("databaseName");

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await closeAllDbClients();
});

describe("per-run test database", () => {
  it("is unique to this run and has migrations applied", async () => {
    expect(databaseName).toMatch(/^steadum_t_\d+_[0-9a-f]+$/);
    expect(new URL(databaseUrl).pathname).toBe(`/${databaseName}`);

    const sql = postgres(databaseUrl, { max: 1 });
    try {
      const [row] = await sql<{ current: string; journal: string | null }[]>`
        SELECT current_database() AS current,
               to_regclass('drizzle.__drizzle_migrations')::text AS journal
      `;
      expect(row?.current).toBe(databaseName);
      expect(row?.journal).toBe("drizzle.__drizzle_migrations");
    } finally {
      await sql.end();
    }
  });
});

describe("GET /api/v1/health/ready", () => {
  it("returns 200 {status: ready} when the database answers", async () => {
    vi.stubEnv("DATABASE_URL", databaseUrl);
    const res = await ready();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ready" });
  });

  it("returns 503 when the database is unreachable", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://steadum:x@127.0.0.1:1/steadum");
    const res = await ready();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "not_ready" });
  });

  it("returns 503 when DATABASE_URL is not configured", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    const res = await ready();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "not_ready" });
  });
});
