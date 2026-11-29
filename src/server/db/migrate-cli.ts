import { loadLocalEnv, requireDatabaseUrl } from "./cli-env";
import { runMigrations } from "./migrate";

loadLocalEnv();
await runMigrations(requireDatabaseUrl());
console.log("migrations applied");
