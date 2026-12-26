import { fileURLToPath } from "node:url";

import { describePrivateDir, findPrivateDir } from "./private-dir";

// Run by `make test` (HARNESS-7): says whether the spec-coverage reference
// check runs against the private repo or is skipped, and where it looked.
console.log(describePrivateDir(findPrivateDir(fileURLToPath(new URL("../../../", import.meta.url)))));
