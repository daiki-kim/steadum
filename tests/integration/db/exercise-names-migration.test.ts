import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runMigrations } from "@/server/db/migrate";
import { runSeed } from "@/server/db/seed";
import { catalogExercises } from "@/server/db/seed-data/exercises";
import type { TestDatabase } from "../../support/test-database";
import { createEmptyDatabase, migrationsBefore } from "./migration-support";

/**
 * UX-2: preset exercise names become English only. The migration that drops
 * `exercises.name_en` / `workout_session_exercises.name_en_snapshot` must
 * carry data that the previous schema and seed left behind.
 *
 * Start state = the migrations before it plus the previous seed rows, frozen
 * in data/presets-before-ux2.json (the seed as of d790309).
 */

type OldPreset = {
  id: string;
  catalog_slug: string;
  name: string;
  name_en: string;
  category: string;
  muscle_tags: string[];
  equipment: string;
  record_mode: string;
  side_multiplier: number;
};

const OLD_PRESETS: OldPreset[] = JSON.parse(readFileSync(new URL("./data/presets-before-ux2.json", import.meta.url), "utf8"));
const MIGRATION_TAG = "0002_exercise_names_english";

let db: TestDatabase;
let sql: postgres.Sql;
let oldFolder: string;

beforeEach(async () => {
  db = await createEmptyDatabase();
  oldFolder = migrationsBefore(MIGRATION_TAG, "UX-2");
  await runMigrations(db.url, oldFolder);
  sql = postgres(db.url, { max: 1, onnotice: () => undefined });
  // The previous seed: Japanese `name`, English `name_en`.
  for (const preset of OLD_PRESETS) {
    await sql`INSERT INTO exercises ${sql({ ...preset, owner_id: null })}`;
  }
});

afterEach(async () => {
  await sql?.end();
  rmSync(oldFolder, { recursive: true, force: true });
  await db.drop();
});

const presetBySlug = (slug: string) => OLD_PRESETS.find((preset) => preset.catalog_slug === slug)!;

describe("migration 0002: preset exercise names in English only", () => {
  it("renames presets and their past snapshots, keeps own exercises and other snapshots, and drops the English columns", async () => {
    const bench = presetBySlug("barbell-bench-press");
    const pullUp = presetBySlug("pull-up");
    expect(bench.name).toBe("バーベルベンチプレス");

    const [user] = await sql<{ id: string }[]>`INSERT INTO users (google_sub, email) VALUES ('ux2-sub', 'ux2@example.com') RETURNING id`;
    const owner = user!.id;
    const [mine] = await sql<{ id: string }[]>`
      INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${owner}, 'マイプレス', 'chest', 'machine', 'weighted') RETURNING id
    `;
    const session = randomUUID();
    await sql`
      INSERT INTO workout_sessions (id, owner_id, name, status, started_at, ended_at)
      VALUES (${session}, ${owner}, '胸の日', 'completed', '2026-11-01T09:00:00Z', '2026-11-01T10:00:00Z')
    `;
    const snapshot = (position: number, exerciseId: string | null, name: string, nameEn: string | null) => ({
      owner_id: owner,
      session_id: session,
      exercise_id: exerciseId,
      position,
      name_snapshot: name,
      name_en_snapshot: nameEn,
      record_mode_snapshot: "weighted",
      side_multiplier_snapshot: 1,
    });
    await sql`INSERT INTO workout_session_exercises ${sql([
      snapshot(0, bench.id, bench.name, bench.name_en),
      snapshot(1, mine!.id, "マイプレス", null),
      snapshot(2, null, "消えた種目", null),
      // A preset recorded under an older English name keeps the name it was recorded with.
      snapshot(3, pullUp.id, pullUp.name, "Pull Up (old)"),
      // A preset record whose exercise link is gone still moves to its English name.
      snapshot(4, null, "ディップス", "Chest Dip"),
    ])}`;

    await runMigrations(db.url);

    // The migration alone renames the presets (before the seed runs again).
    const presets = await sql<{ id: string; name: string }[]>`SELECT id, name FROM exercises WHERE owner_id IS NULL ORDER BY id`;
    expect(presets).toHaveLength(OLD_PRESETS.length);
    for (const row of presets) {
      expect(row.name).toBe(OLD_PRESETS.find((preset) => preset.id === row.id)!.name_en);
    }
    await runSeed(db.url);
    const [own] = await sql<{ name: string }[]>`SELECT name FROM exercises WHERE id = ${mine!.id}`;
    expect(own!.name).toBe("マイプレス");

    const snapshots = await sql<{ name_snapshot: string }[]>`
      SELECT name_snapshot FROM workout_session_exercises WHERE session_id = ${session} ORDER BY position
    `;
    expect(snapshots.map((row) => row.name_snapshot)).toEqual(["Barbell Bench Press", "マイプレス", "消えた種目", "Pull Up (old)", "Chest Dip"]);

    const columns = await sql<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('exercises', 'workout_session_exercises') AND column_name LIKE 'name%'
      ORDER BY table_name, column_name
    `;
    expect(columns).toEqual([
      { table_name: "exercises", column_name: "name" },
      { table_name: "workout_session_exercises", column_name: "name_snapshot" },
    ]);
  });

  it("leaves the presets exactly as the current seed defines them", async () => {
    await runMigrations(db.url);
    await runSeed(db.url);
    const rows = await sql<{ catalog_slug: string; name: string }[]>`SELECT catalog_slug, name FROM exercises WHERE owner_id IS NULL`;
    const seeded = new Map(catalogExercises.map((exercise) => [exercise.slug, exercise.name]));
    expect(new Map(rows.map((row) => [row.catalog_slug, row.name]))).toEqual(seeded);
  });
});
