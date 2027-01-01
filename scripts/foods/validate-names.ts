/**
 * Checks the drafted display names of the MEXT table foods (FOOD-13, DESIGN-8 5).
 *
 *   npx tsx scripts/foods/validate-names.ts [src/server/db/seed-data/mext-2023.names.json] [--write]
 *
 * Prints every problem `validateMextNames` finds (a number anywhere, an
 * unknown key, a missing or repeated 食品番号, a clashing name …) and exits 1,
 * or exits 0 when the file is valid. The file must also be in its canonical
 * form (one entry per line); `--write` rewrites a valid file into it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { formatMextNames, seedNameContext, validateMextNames, type MextNames } from "../../src/server/db/seed-data/mext-names";

const args = process.argv.slice(2);
const write = args.includes("--write");
const path = resolve(args.find((arg) => arg !== "--write") ?? "src/server/db/seed-data/mext-2023.names.json");

const text = readFileSync(path, "utf8");
let raw: unknown;
try {
  raw = JSON.parse(text);
} catch (error) {
  console.error(`validate-names: ${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const errors = validateMextNames(raw, seedNameContext());
if (errors.length > 0) {
  for (const error of errors) console.error(`validate-names: ${error}`);
  console.error(`validate-names: ${errors.length} problem(s) in ${path}`);
  process.exit(1);
}
const canonical = formatMextNames(raw as MextNames);
if (canonical !== text) {
  if (!write) {
    console.error(`validate-names: ${path} is valid but not in canonical form; rerun with --write`);
    process.exit(1);
  }
  writeFileSync(path, canonical);
}
console.info(`validate-names: ${(raw as MextNames).foods.length} names OK`);
