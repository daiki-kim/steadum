import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadLocalEnv, resolveLocalEnvFile } from "@/server/db/cli-env";
import { migrationsFolder } from "@/server/db/migrate";

afterEach(() => {
  vi.unstubAllEnvs();
});

function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "steadum-env-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body);
  return dir;
}

describe("resolveLocalEnvFile", () => {
  it("prefers .env", () => {
    const dir = dirWith({ ".env": "A=1\n", ".env.example": "A=2\n" });
    expect(resolveLocalEnvFile(dir)).toBe(path.join(dir, ".env"));
  });

  it("falls back to .env.example", () => {
    const dir = dirWith({ ".env.example": "A=2\n" });
    expect(resolveLocalEnvFile(dir)).toBe(path.join(dir, ".env.example"));
  });

  it("returns null when neither exists", () => {
    expect(resolveLocalEnvFile(dirWith({}))).toBeNull();
  });
});

describe("loadLocalEnv", () => {
  it("fills DATABASE_URL from the env file when unset", () => {
    vi.stubEnv("DATABASE_URL", undefined);
    const dir = dirWith({ ".env.example": "DATABASE_URL=postgres://from-example/db\n" });
    loadLocalEnv(dir);
    expect(process.env.DATABASE_URL).toBe("postgres://from-example/db");
  });

  it("does not override a DATABASE_URL already in the environment", () => {
    vi.stubEnv("DATABASE_URL", "postgres://explicit/db");
    const dir = dirWith({ ".env": "DATABASE_URL=postgres://from-file/db\n" });
    loadLocalEnv(dir);
    expect(process.env.DATABASE_URL).toBe("postgres://explicit/db");
  });
});

describe("migrationsFolder", () => {
  it("defaults to db/migrations under the working directory", () => {
    vi.stubEnv("MIGRATIONS_FOLDER", undefined);
    expect(migrationsFolder()).toBe(path.resolve(process.cwd(), "db/migrations"));
  });

  it("can be overridden with MIGRATIONS_FOLDER", () => {
    vi.stubEnv("MIGRATIONS_FOLDER", "/app/db/migrations");
    expect(migrationsFolder()).toBe("/app/db/migrations");
  });
});
