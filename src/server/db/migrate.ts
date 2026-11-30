import path from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** `db/migrations` under the working directory, unless MIGRATIONS_FOLDER says otherwise (e.g. in the container). */
export function migrationsFolder(): string {
  return process.env.MIGRATIONS_FOLDER || path.resolve(process.cwd(), "db/migrations");
}

/**
 * Journal times (`created_at`) of the migrations 0000–0003 that REL-2
 * squashed into 0000_init before production first ran the app. A database
 * that recorded any of them already has (part of) the schema, so 0000_init
 * would fail half way on it.
 */
const PRE_SQUASH_MIGRATION_TIMES = [1795840701489, 1795851247787, 1795918199911, 1795950106190];

async function assertNotPreSquash(sql: postgres.Sql): Promise<void> {
  const [journal] = await sql<{ exists: boolean }[]>`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists`;
  if (!journal?.exists) return;
  const rows = await sql<{ count: number; name: string }[]>`
    SELECT count(*)::int AS count, current_database() AS name FROM drizzle.__drizzle_migrations
    WHERE created_at = ANY(${PRE_SQUASH_MIGRATION_TIMES})
  `;
  const row = rows[0];
  if (row && row.count > 0) {
    throw new Error(
      `database "${row.name}" was migrated with the migrations squashed into 0000_init (REL-2); nothing was changed. ` +
        `Recreate it empty; for the local development database: docker compose -f compose.yaml exec -T db sh -c 'dropdb -U steadum --force ${row.name} && createdb -U steadum ${row.name}', then make up (docs/development.md)`,
    );
  }
}

/** Applies every pending drizzle-kit migration to `url`. */
export async function runMigrations(url: string, folder: string = migrationsFolder()): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await assertNotPreSquash(sql);
    await migrate(drizzle(sql), { migrationsFolder: folder });
  } finally {
    await sql.end();
  }
}
