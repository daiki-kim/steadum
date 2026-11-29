/**
 * Writes src/i18n/namespaces.generated.ts from messages/<locale>/*.json and
 * fails (exit 1) on an invalid catalog. Run by the package.json pre-scripts;
 * by hand: `npm run i18n:generate`. See catalog-files.ts.
 */
import { fileURLToPath } from "node:url";

import { writeNamespaceModule } from "./catalog-files";

const messagesDir = fileURLToPath(new URL("../../messages/", import.meta.url));
const outFile = fileURLToPath(new URL("./namespaces.generated.ts", import.meta.url));

try {
  writeNamespaceModule(messagesDir, outFile);
} catch (error) {
  console.error(`i18n:generate: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
