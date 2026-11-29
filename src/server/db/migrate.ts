import path from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** `db/migrations` under the working directory, unless MIGRATIONS_FOLDER says otherwise (e.g. in the container). */
export function migrationsFolder(): string {
  return process.env.MIGRATIONS_FOLDER || path.resolve(process.cwd(), "db/migrations");
}

/** Applies every pending drizzle-kit migration to `url`. */
export async function runMigrations(url: string, folder: string = migrationsFolder()): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await migrate(drizzle(sql), { migrationsFolder: folder });
  } finally {
    await sql.end();
  }
}
