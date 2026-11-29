import type { TestProject } from "vitest/node";

import { createTestDatabase } from "../support/test-database";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    databaseName: string;
  }
}

export default async function setup(project: TestProject) {
  const database = await createTestDatabase();
  project.provide("databaseUrl", database.url);
  project.provide("databaseName", database.name);
  process.env.DATABASE_URL = database.url;

  return async () => {
    await database.drop();
  };
}
