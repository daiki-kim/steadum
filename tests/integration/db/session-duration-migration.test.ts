import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";

import { runMigrations } from "@/server/db/migrate";

import type { TestDatabase } from "../../support/test-database";
import { createEmptyDatabase, migrationsUpTo } from "./migration-support";

/**
 * WK-6 (DESIGN-7 2.4): the migration that adds `workout_sessions.duration_seconds`
 * backfills completed sessions from end − start only where that is a real
 * tracked duration (60 to 86,400 seconds); a sub-minute one is the "logged
 * after the fact" case and becomes "not entered", as does anything longer
 * than a day and every session in progress. It starts from the real state
 * before it: the migrations up to 0005 as merged.
 */

const databases: TestDatabase[] = [];

afterEach(async () => {
  while (databases.length > 0) await databases.pop()!.drop();
});

const BEFORE_WK6 = "0005_nutrition_target_split";

async function withClient<T>(url: string, run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

describe("the session-duration migration (WK-6)", () => {
  it("keeps end − start of 60 s to 86,400 s, and leaves shorter, longer and active sessions NULL", async () => {
    const db = await createEmptyDatabase();
    databases.push(db);
    const before = migrationsUpTo(BEFORE_WK6, "WK-6");
    try {
      await runMigrations(db.url, before.folder);
    } finally {
      before.remove();
    }

    const seconds = { s59: 59, s60: 60, s3725: 3725, s86400: 86_400, s86401: 86_401 } as const;
    const ids = await withClient(db.url, async (sql) => {
      const [user] = await sql<{ id: string }[]>`INSERT INTO users (google_sub) VALUES ('wk6-migration') RETURNING id`;
      const owner = user!.id;
      const made: Record<string, string> = {};
      for (const [name, length] of Object.entries(seconds)) {
        const [row] = await sql<{ id: string }[]>`
          INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
          VALUES (${owner}, ${name}, 'completed', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z'::timestamptz + make_interval(secs => ${length}))
          RETURNING id`;
        made[name] = row!.id;
      }
      const [active] = await sql<{ id: string }[]>`
        INSERT INTO workout_sessions (owner_id, name, status, started_at) VALUES (${owner}, 'active', 'active', '2026-12-01T09:00:00Z') RETURNING id`;
      made.active = active!.id;
      return made;
    });

    await runMigrations(db.url);

    const rows = await withClient(db.url, (sql) => sql<{ id: string; duration_seconds: number | null; ended_at: Date | null }[]>`
      SELECT id, duration_seconds, ended_at FROM workout_sessions`);
    const byId = new Map(rows.map((row) => [row.id, row.duration_seconds]));
    expect(Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, byId.get(id)]))).toEqual({
      s59: null,
      s60: 60,
      s3725: 3725,
      s86400: 86_400,
      s86401: null,
      active: null,
    });
    // The completion time is kept as it was.
    expect(rows.filter((row) => row.ended_at !== null)).toHaveLength(5);
  });
});
