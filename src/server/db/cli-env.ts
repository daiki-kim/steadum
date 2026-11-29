import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * Environment for the local DB CLIs (`npm run db:migrate`, `npm run db:seed`).
 * Next.js loads .env for the app, but plain node scripts do not, so the CLIs
 * read `.env` (or `.env.example`'s local defaults when there is no .env).
 * Variables already set in the environment always win.
 */
export function resolveLocalEnvFile(dir: string = process.cwd()): string | null {
  for (const name of [".env", ".env.example"]) {
    const file = path.join(dir, name);
    if (existsSync(file)) return file;
  }
  return null;
}

export function loadLocalEnv(dir: string = process.cwd()): string | null {
  const file = resolveLocalEnvFile(dir);
  if (!file) return null;
  const values = parseEnv(readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] === undefined && value !== undefined) process.env[key] = value;
  }
  return file;
}

export function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set (and no .env / .env.example provides it)");
    process.exit(1);
  }
  return url;
}
