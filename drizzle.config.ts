import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./db/migrations",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://steadum:steadum-local-only@127.0.0.1:5432/steadum",
  },
  strict: true,
  verbose: true,
});
