import { loadLocalEnv, requireDatabaseUrl } from "./cli-env";
import { runSeed } from "./seed";

loadLocalEnv();
await runSeed(requireDatabaseUrl());
console.log("seed applied");
