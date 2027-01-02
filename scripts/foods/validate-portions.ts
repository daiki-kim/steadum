/**
 * Checks the drafted natural portions of the MEXT table foods (FOOD-14, DESIGN-8 5).
 *
 *   npx tsx scripts/foods/validate-portions.ts [src/server/db/seed-data/mext-2023.portions.json] [--write]
 *
 * Prints every problem `validateMextPortions` finds (a number other than a
 * portion's grams, an unknown key, an unknown, repeated or twin 食品番号,
 * grams out of a candidate's bounds …) and exits 1, or exits 0 when the file
 * is valid. The file must also be in its canonical form (one food per line);
 * `--write` rewrites a valid file into it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { formatMextPortions, seedPortionContext, validateMextPortions, type MextPortions } from "../../src/server/db/seed-data/mext-portions";

const args = process.argv.slice(2);
const write = args.includes("--write");
const path = resolve(args.find((arg) => arg !== "--write") ?? "src/server/db/seed-data/mext-2023.portions.json");

const text = readFileSync(path, "utf8");
let raw: unknown;
try {
  raw = JSON.parse(text);
} catch (error) {
  console.error(`validate-portions: ${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const errors = validateMextPortions(raw, seedPortionContext());
if (errors.length > 0) {
  for (const error of errors) console.error(`validate-portions: ${error}`);
  console.error(`validate-portions: ${errors.length} problem(s) in ${path}`);
  process.exit(1);
}
const canonical = formatMextPortions(raw as MextPortions);
if (canonical !== text) {
  if (!write) {
    console.error(`validate-portions: ${path} is valid but not in canonical form; rerun with --write`);
    process.exit(1);
  }
  writeFileSync(path, canonical);
}
const portions = (raw as MextPortions).foods.reduce((sum, entry) => sum + entry.portions.length, 0);
console.info(`validate-portions: ${(raw as MextPortions).foods.length} foods, ${portions} portions OK`);
