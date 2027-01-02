import { getTableName } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { exportExcludedTables, ownedTables } from "@/server/db/schema";
import { createTestDatabase, type TestDatabase } from "../../support/test-database";

const EXPECTED_TABLES = [
  "users",
  "auth_sessions",
  "profiles",
  "onboarding_states",
  "exercises",
  "workout_templates",
  "workout_template_exercises",
  "workout_sessions",
  "workout_session_exercises",
  "workout_sets",
  "foods",
  "food_sources",
  "food_search_terms",
  "food_servings",
  "dish_components",
  "food_entries",
  "custom_menus",
  "custom_menu_items",
  "nutrition_targets",
  "body_records",
  "body_goals",
  "idempotency_records",
  "invites",
  "allowed_accounts",
  "news_items",
  "news_read_states",
].sort();

/**
 * Tables with no owner: the users themselves, invites (the admin's, not the
 * invited account's; INV-2), the cited sources of the common catalog
 * (FOOD-10; no user row points at one) and the common foods' search terms
 * (FOOD-12; own foods are searched by `foods.search_key`) and the recipe
 * dishes' components (FOOD-16; only common foods are dishes) and the service
 * news (NEWS-1; written by the admin, read by everyone).
 */
const UNOWNED_TABLES = ["users", "invites", "food_sources", "food_search_terms", "dish_components", "news_items"];

/** Tables whose rows can be edited through the API and therefore carry an optimistic-lock version. */
const VERSIONED_TABLES = [
  "profiles",
  "exercises",
  "workout_templates",
  "workout_sessions",
  "workout_session_exercises",
  "workout_sets",
  "foods",
  "food_entries",
  "custom_menus",
  "nutrition_targets",
  "body_records",
  "body_goals",
  "invites",
  "news_items",
].sort();

// A database with migrations only (no seed), so this file also proves that
// the migrations apply to an empty database on their own.
let database: TestDatabase;
let sql: postgres.Sql;

beforeAll(async () => {
  database = await createTestDatabase({ afterMigrate: async () => undefined });
  sql = postgres(database.url, { max: 1, onnotice: () => undefined });
});

afterAll(async () => {
  await sql?.end();
  await database?.drop();
});

async function tablesWithColumn(column: string): Promise<string[]> {
  const rows = await sql<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = ${column}
    ORDER BY table_name
  `;
  return rows.map((row) => row.table_name);
}

describe("migrations on an empty database", () => {
  it("create exactly the expected tables", async () => {
    const rows = await sql<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `;
    expect(rows.map((row) => row.table_name).sort()).toEqual(EXPECTED_TABLES);
  });

  it("leave the catalog empty until the seed runs", async () => {
    const [row] = await sql<{ exercises: number; foods: number }[]>`
      SELECT (SELECT count(*)::int FROM exercises) AS exercises, (SELECT count(*)::int FROM foods) AS foods
    `;
    expect(row).toEqual({ exercises: 0, foods: 0 });
  });

  it("give every updatable resource a version column", async () => {
    expect(await tablesWithColumn("version")).toEqual(VERSIONED_TABLES);
  });
});

describe("onboarding_states.focus (ONB-3)", () => {
  it("is a nullable text column guarded by onboarding_focus_valid", async () => {
    const columns = await sql<{ data_type: string; is_nullable: string; column_default: string | null }[]>`
      SELECT data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'onboarding_states' AND column_name = 'focus'
    `;
    expect(columns).toEqual([{ data_type: "text", is_nullable: "YES", column_default: null }]);
    const checks = await sql<{ definition: string }[]>`
      SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'onboarding_states'::regclass AND conname = 'onboarding_focus_valid'
    `;
    expect(checks).toHaveLength(1);
    for (const focus of ["workouts", "meals", "both"]) expect(checks[0]!.definition).toContain(`'${focus}'`);
  });
});

describe("ownership", () => {
  it("ownedTables lists exactly the tables with an owner_id column", async () => {
    const listed = ownedTables.map((table) => getTableName(table)).sort();
    expect(listed).toEqual(await tablesWithColumn("owner_id"));
    // Everything except the users table itself, the admin's invites and the catalog's sources is owned.
    expect(listed).toEqual(EXPECTED_TABLES.filter((name) => !UNOWNED_TABLES.includes(name)));
  });

  it("exportExcludedTables names owned tables only, each with a reason", () => {
    const owned = new Set<unknown>(ownedTables);
    for (const { table, reason } of exportExcludedTables) {
      expect(owned.has(table), getTableName(table)).toBe(true);
      expect(reason.length).toBeGreaterThan(10);
    }
    const names = exportExcludedTables.map(({ table }) => getTableName(table));
    expect(new Set(names).size).toBe(names.length);
    expect(names.sort()).toEqual(["allowed_accounts", "auth_sessions", "idempotency_records"]);
  });

  it("every owner_id references users(id) ON DELETE CASCADE", async () => {
    const rows = await sql<{ table_name: string; delete_rule: string }[]>`
      SELECT tc.table_name, rc.delete_rule
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      JOIN information_schema.referential_constraints rc
        ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
        AND kcu.column_name = 'owner_id' AND ccu.table_name = 'users' AND ccu.column_name = 'id'
      ORDER BY tc.table_name
    `;
    expect(rows.map((row) => row.table_name)).toEqual(await tablesWithColumn("owner_id"));
    expect(new Set(rows.map((row) => row.delete_rule))).toEqual(new Set(["CASCADE"]));
  });

  it("no foreign key blocks deleting a user (no RESTRICT / NO ACTION anywhere)", async () => {
    const rows = await sql<{ constraint_name: string; delete_rule: string }[]>`
      SELECT constraint_name, delete_rule FROM information_schema.referential_constraints
      WHERE constraint_schema = 'public' AND delete_rule NOT IN ('CASCADE', 'SET NULL')
    `;
    expect(rows).toEqual([]);
  });
});
