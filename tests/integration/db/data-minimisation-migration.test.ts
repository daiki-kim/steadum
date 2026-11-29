import { rmSync } from "node:fs";

import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runMigrations } from "@/server/db/migrate";
import { runSeed } from "@/server/db/seed";
import type { TestDatabase } from "../../support/test-database";
import { createEmptyDatabase, migrationsBefore } from "./migration-support";

/**
 * SEC-7: the email moves from `users` to `auth_sessions`, and the unused
 * columns go. Start state = every migration before it, with rows written the
 * way the previous code wrote them.
 */

const MIGRATION_TAG = "0003_data_minimisation";

let db: TestDatabase;
let sql: postgres.Sql;
let oldFolder: string;

beforeEach(async () => {
  db = await createEmptyDatabase();
  oldFolder = migrationsBefore(MIGRATION_TAG, "SEC-7");
  await runMigrations(db.url, oldFolder);
  sql = postgres(db.url, { max: 1, onnotice: () => undefined });
});

afterEach(async () => {
  await sql?.end();
  rmSync(oldFolder, { recursive: true, force: true });
  await db.drop();
});

async function columnsOf(table: string): Promise<string[]> {
  const rows = await sql<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} ORDER BY column_name
  `;
  return rows.map((row) => row.column_name);
}

describe("migration 0003: data minimisation", () => {
  it("keeps live sessions signed in with their user's address, deletes expired ones, and drops the unused columns", async () => {
    const [a] = await sql<{ id: string }[]>`
      INSERT INTO users (google_sub, email, last_login_at) VALUES ('sec7-a', 'a@example.com', now()) RETURNING id
    `;
    const [b] = await sql<{ id: string }[]>`INSERT INTO users (google_sub, email) VALUES ('sec7-b', 'b@example.com') RETURNING id`;
    await sql`INSERT INTO profiles (owner_id, display_name, height_cm) VALUES (${a!.id}, 'Aki', 171.5)`;
    await sql`
      INSERT INTO auth_sessions (owner_id, token_hash, expires_at, reauthenticated_at) VALUES
        (${a!.id}, 'live-a-1', now() + interval '1 day', now()),
        (${a!.id}, 'live-a-2', now() + interval '30 days', NULL),
        (${b!.id}, 'live-b', now() + interval '1 day', NULL),
        (${b!.id}, 'expired-b', now() - interval '1 second', NULL)
    `;

    await runMigrations(db.url);

    const sessions = await sql<{ token_hash: string; email: string; owner_id: string }[]>`
      SELECT token_hash, email, owner_id FROM auth_sessions ORDER BY token_hash
    `;
    expect(sessions).toEqual([
      { token_hash: "live-a-1", email: "a@example.com", owner_id: a!.id },
      { token_hash: "live-a-2", email: "a@example.com", owner_id: a!.id },
      { token_hash: "live-b", email: "b@example.com", owner_id: b!.id },
    ]);
    const [reauth] = await sql<{ at: Date | null }[]>`SELECT reauthenticated_at AS at FROM auth_sessions WHERE token_hash = 'live-a-1'`;
    expect(reauth!.at).not.toBeNull();
    const [profile] = await sql<{ height_cm: string }[]>`SELECT height_cm::text FROM profiles WHERE owner_id = ${a!.id}`;
    expect(profile!.height_cm).toBe("171.5");

    expect(await columnsOf("users")).toEqual(["created_at", "google_sub", "id"]);
    expect(await columnsOf("auth_sessions")).toEqual(["created_at", "email", "expires_at", "id", "owner_id", "reauthenticated_at", "token_hash"]);
    expect(await columnsOf("profiles")).not.toContain("display_name");
    const [nullable] = await sql<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns WHERE table_name = 'auth_sessions' AND column_name = 'email'
    `;
    expect(nullable!.is_nullable).toBe("NO");
  });

  it("runs on a database with no rows yet, and on a fresh database, with the seed after it", async () => {
    await runMigrations(db.url);
    await runSeed(db.url);
    expect(await columnsOf("users")).toEqual(["created_at", "google_sub", "id"]);

    const fresh = await createEmptyDatabase();
    try {
      await runMigrations(fresh.url);
      await runSeed(fresh.url);
      const client = postgres(fresh.url, { max: 1, onnotice: () => undefined });
      try {
        const rows = await client<{ column_name: string }[]>`
          SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'auth_sessions' AND column_name = 'email'
        `;
        expect(rows).toHaveLength(1);
      } finally {
        await client.end();
      }
    } finally {
      await fresh.drop();
    }
  });
});
