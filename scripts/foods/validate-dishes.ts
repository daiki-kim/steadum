/**
 * Checks the drafted recipe dishes (FOOD-16, DESIGN-8 5).
 *
 *   npx tsx scripts/foods/validate-dishes.ts [src/server/db/seed-data/dishes.json] [--write]
 *
 * Prints every problem `validateDishes` finds (a number other than grams, an
 * unknown key, a component that is not a table food of the catalog, a name
 * another common food has …) and exits 1, or exits 0 when the file is valid.
 * The file must also be in its canonical form (one dish per line); `--write`
 * rewrites a valid file into it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { seedDishContext } from "../../src/server/db/seed";
import { formatDishes, validateDishes, type Dishes } from "../../src/server/db/seed-data/dishes";

const args = process.argv.slice(2);
const write = args.includes("--write");
const path = resolve(args.find((arg) => arg !== "--write") ?? "src/server/db/seed-data/dishes.json");

const text = readFileSync(path, "utf8");
let raw: unknown;
try {
  raw = JSON.parse(text);
} catch (error) {
  console.error(`validate-dishes: ${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const errors = validateDishes(raw, seedDishContext());
if (errors.length > 0) {
  for (const error of errors) console.error(`validate-dishes: ${error}`);
  console.error(`validate-dishes: ${errors.length} problem(s) in ${path}`);
  process.exit(1);
}
const canonical = formatDishes(raw as Dishes);
if (canonical !== text) {
  if (!write) {
    console.error(`validate-dishes: ${path} is valid but not in canonical form; rerun with --write`);
    process.exit(1);
  }
  writeFileSync(path, canonical);
}
const dishes = (raw as Dishes).dishes;
console.info(`validate-dishes: ${dishes.length} dishes, ${dishes.reduce((sum, dish) => sum + dish.components.length, 0)} components OK`);
