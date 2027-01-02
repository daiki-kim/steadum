import { CALORIES_DECIMALS, FOOD_NAME_MAX, GRAMS_DECIMALS, SERVING_LABEL_MAX, SERVING_QUANTITY_DECIMALS, SERVING_QUANTITY_MAX, hasAtMostDecimals } from "@/shared/foods";
import { normalizeSearch } from "@/shared/search";

import type { CatalogNutrients } from "./foods";
// The import attribute is what Node's own ESM loader requires (Playwright's global setup seeds through it).
import data from "./dishes.json" with { type: "json" };

/**
 * Recipe dishes of the common catalog (DESIGN-8 3.2, FOOD-16): everyday dishes
 * (丼, 麺, 汁物, 定食のおかず, 惣菜) as the catalog foods one portion is made
 * of, with their grams (cooked forms where the tables have them, seasonings
 * included), and the portion's cooked weight. Drafted in a Claude Code session
 * and reviewed in a PR; nothing here is a nutrient value: the seed computes a
 * dish's per-100 g values from its components' (`dishNutrients`), so a table
 * update recomputes them, and `validateDishes` takes no number but grams.
 * Every dish is an estimate (「料理」「目安」, its portion read with 「約」).
 */
export type DishComponent = {
  /** Catalog slug of a table food (`mext-<食品番号>`, or a seed twin's slug). */
  food: string;
  /** Grams in one portion, as the food is listed (a cooked form's cooked grams). */
  grams: number;
};

export type Dish = {
  /** `dish-<words>`: the row's identity (its id derives from it). Never rename. */
  slug: string;
  name: string;
  nameEn: string;
  /** Hiragana reading of the name's words before its brackets, for a name with kanji. */
  reading?: string;
  aliases?: string[];
  aliasesEn?: string[];
  /** The dish's one natural portion (「1杯」「1人前」), `grams` of it. */
  portion: { label: string; labelEn: string };
  /** The cooked weight of one portion: water added (soups, broth) or lost (simmering, grilling) included. */
  grams: number;
  components: DishComponent[];
};

export type Dishes = { about: string; dishes: Dish[] };

export type DishContext = {
  /** Every other common food by slug, with its origin: a component must be a table food. */
  foods: ReadonlyMap<string, { origin: string }>;
  /** Names of the other common foods, which a dish's name must not repeat. */
  otherNames: readonly { name: string; nameEn: string }[];
};

const FILE_KEYS = ["about", "dishes"];
const DISH_KEYS = ["slug", "name", "nameEn", "reading", "aliases", "aliasesEn", "portion", "grams", "components"];
const PORTION_KEYS = ["label", "labelEn"];
const COMPONENT_KEYS = ["food", "grams"];
export const DISH_COMPONENTS_MAX = 30;
export const DISH_ALIASES_MAX = 4;
/** A cooked weight over this many times its components' grams is a typing mistake (the wateriest soup is about 3.5). */
export const DISH_WATER_RATIO_MAX = 4;
export const DISH_ALIASES_EN_MAX = 3;
const SLUG = /^dish-[a-z0-9]+(-[a-z0-9]+)*$/;
const HIRAGANA = /^[ぁ-ゖー]+$/u;
const GRAMS_PATH = /^\$\.dishes\[\d+\](\.components\[\d+\])?\.grams$/;

/** Paths of every number outside a dish's or a component's `grams`, and of every boolean or null, anywhere in `value`. */
function nonText(value: unknown, path: string, found: string[]): void {
  if (typeof value === "string") return;
  if (typeof value === "number" && GRAMS_PATH.test(path)) return;
  if (Array.isArray(value)) value.forEach((item, i) => nonText(item, `${path}[${i}]`, found));
  else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) nonText(item, `${path}.${key}`, found);
  else found.push(`${path}: ${typeof value === "number" ? "number" : String(value)} field (only grams are numbers)`);
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value === value.trim();

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Why `grams` is not an amount (> 0, at most SERVING_QUANTITY_MAX, 3 decimals), or null. */
function gramsError(grams: unknown): string | null {
  if (typeof grams !== "number" || !Number.isFinite(grams)) return "missing or not a number";
  if (grams <= 0 || grams > SERVING_QUANTITY_MAX) return `must be > 0 and at most ${SERVING_QUANTITY_MAX}`;
  if (!hasAtMostDecimals(grams, SERVING_QUANTITY_DECIMALS)) return `more than ${SERVING_QUANTITY_DECIMALS} decimals`;
  return null;
}

/**
 * Every reason `raw` is not a valid dishes file for `context` (empty when it
 * is): a number anywhere but a dish's or a component's grams (so no nutrient
 * can come in through it), a boolean or null; an unknown key; a slug that is
 * not `dish-<words>` or repeats; a blank or too long name, or one another
 * common food or dish has (compared as searches compare them); a reading that
 * is not hiragana; too many aliases; a blank or too long portion label; no
 * component or more than DISH_COMPONENTS_MAX; a component that is not a table
 * food of the catalog (unknown, typical, another dish), or repeats; grams out
 * of an amount's bounds; a cooked weight under half of its components' grams
 * (nothing loses half its weight by cooking here) or over DISH_WATER_RATIO_MAX
 * times them (no soup adds that much water): both are typing mistakes; a
 * cooked weight that is not whole grams (an estimate, read with 「約」).
 */
export function validateDishes(raw: unknown, context: DishContext): string[] {
  const errors: string[] = [];
  nonText(raw, "$", errors);
  if (!isRecord(raw)) return [...errors, "$: not an object"];
  for (const key of Object.keys(raw)) if (!FILE_KEYS.includes(key)) errors.push(`$.${key}: unknown key`);
  if (!text(raw.about)) errors.push("$.about: missing or blank");
  const entries = raw.dishes;
  if (!Array.isArray(entries)) return [...errors, "$.dishes: not a list"];

  const names = new Map<string, string>();
  const namesEn = new Map<string, string>();
  for (const other of context.otherNames) {
    names.set(normalizeSearch(other.name), "another common food");
    namesEn.set(normalizeSearch(other.nameEn), "another common food");
  }
  const slugs = new Set(entries.flatMap((entry: unknown) => (isRecord(entry) && typeof entry.slug === "string" ? [entry.slug] : [])));
  const seen = new Set<string>();
  entries.forEach((entry: unknown, i) => {
    const at = `$.dishes[${i}]`;
    if (!isRecord(entry)) return void errors.push(`${at}: not an object`);
    const slug = typeof entry.slug === "string" ? entry.slug : "";
    const label = `${at} (${slug})`;
    for (const key of Object.keys(entry)) if (!DISH_KEYS.includes(key)) errors.push(`${label}.${key}: unknown key`);
    if (!SLUG.test(slug)) errors.push(`${label}.slug: not dish-<lowercase words>`);
    else if (seen.has(slug)) errors.push(`${label}: repeated slug`);
    seen.add(slug);

    for (const key of ["name", "nameEn"] as const) {
      const value = entry[key];
      if (!text(value)) {
        errors.push(`${label}.${key}: missing or blank`);
        continue;
      }
      if (value.length > FOOD_NAME_MAX) errors.push(`${label}.${key}: longer than ${FOOD_NAME_MAX}`);
      const normalized = normalizeSearch(value);
      if (normalized === "") errors.push(`${label}.${key}: nothing searchable`);
      const taken = (key === "name" ? names : namesEn).get(normalized);
      if (taken !== undefined) errors.push(`${label}.${key}: 「${value}」 is also the name of ${taken}`);
      else (key === "name" ? names : namesEn).set(normalized, slug);
    }
    if (entry.reading !== undefined && !(typeof entry.reading === "string" && HIRAGANA.test(entry.reading))) errors.push(`${label}.reading: not hiragana`);
    for (const [key, max] of [["aliases", DISH_ALIASES_MAX], ["aliasesEn", DISH_ALIASES_EN_MAX]] as const) {
      const list = entry[key];
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.length === 0 || list.length > max) errors.push(`${label}.${key}: 1 to ${max} texts`);
      else list.forEach((alias, j) => {
        if (!text(alias) || normalizeSearch(alias) === "") errors.push(`${label}.${key}[${j}]: blank`);
      });
    }

    const portion = entry.portion;
    if (!isRecord(portion)) errors.push(`${label}.portion: not an object`);
    else {
      for (const key of Object.keys(portion)) if (!PORTION_KEYS.includes(key)) errors.push(`${label}.portion.${key}: unknown key`);
      for (const key of PORTION_KEYS) {
        const value = portion[key];
        if (!text(value)) errors.push(`${label}.portion.${key}: missing or blank`);
        else if (value.length > SERVING_LABEL_MAX) errors.push(`${label}.portion.${key}: longer than ${SERVING_LABEL_MAX}`);
      }
    }

    const totalError = gramsError(entry.grams);
    if (totalError) errors.push(`${label}.grams: ${totalError}`);
    const components = entry.components;
    if (!Array.isArray(components) || components.length === 0 || components.length > DISH_COMPONENTS_MAX) {
      return void errors.push(`${label}.components: 1 to ${DISH_COMPONENTS_MAX} components`);
    }
    const foods = new Set<string>();
    let sum = 0;
    let summed = true;
    components.forEach((component: unknown, j) => {
      const cat = `${label}.components[${j}]`;
      if (!isRecord(component)) return void errors.push(`${cat}: not an object`);
      for (const key of Object.keys(component)) if (!COMPONENT_KEYS.includes(key)) errors.push(`${cat}.${key}: unknown key`);
      const food = component.food;
      if (!text(food)) errors.push(`${cat}.food: missing or blank`);
      else if (slugs.has(food)) errors.push(`${cat}: ${food} is a dish, not a table food`);
      else if (!context.foods.has(food)) errors.push(`${cat}: no catalog food ${food}`);
      else if (context.foods.get(food)!.origin !== "table") errors.push(`${cat}: ${food} is not a table food (${context.foods.get(food)!.origin})`);
      else if (foods.has(food)) errors.push(`${cat}: ${food} repeated`);
      if (typeof food === "string") foods.add(food);
      const error = gramsError(component.grams);
      if (error) {
        errors.push(`${cat}.grams: ${error}`);
        summed = false;
      } else sum += component.grams as number;
    });
    const rounded = Math.round(sum * 1000) / 1000;
    if (!totalError && summed && (entry.grams as number) * 2 < rounded) {
      errors.push(`${label}.grams: ${entry.grams as number} g is less than half of its components' ${rounded} g`);
    } else if (!totalError && summed && (entry.grams as number) > rounded * DISH_WATER_RATIO_MAX) {
      errors.push(`${label}.grams: ${entry.grams as number} g is more than ${DISH_WATER_RATIO_MAX} times its components' ${rounded} g`);
    } else if (!totalError && !Number.isInteger(entry.grams)) {
      // The portion reads 「1杯 約 314 g」: an estimate in whole grams, not a weighed 313.6 g (FOOD-19).
      errors.push(`${label}.grams: ${entry.grams as number} g is not a whole number of grams`);
    }
  });
  return errors;
}

/** `value` as an exact decimal `digits × 10^-scale` (what its shortest text says). */
function exactDecimal(value: number): { digits: bigint; scale: number } {
  const [mantissa = "0", exponentText = "0"] = String(value).toLowerCase().split("e");
  const [whole = "0", fraction = ""] = mantissa.split(".");
  const scale = fraction.length - Number(exponentText);
  const digits = BigInt(whole + fraction);
  return scale >= 0 ? { digits, scale } : { digits: digits * 10n ** BigInt(-scale), scale: 0 };
}

const NUTRIENT_PLACES: Record<keyof CatalogNutrients, number> = {
  calories: CALORIES_DECIMALS,
  proteinG: GRAMS_DECIMALS,
  fatG: GRAMS_DECIMALS,
  carbG: GRAMS_DECIMALS,
  sugarG: GRAMS_DECIMALS,
  fiberG: GRAMS_DECIMALS,
  saltG: GRAMS_DECIMALS,
};

/**
 * A dish's values per 100 g (DESIGN-8 3.2): Σ(component value × grams / 100) × 100 / cooked grams, in exact
 * decimal arithmetic on the numbers as written, rounded once half up to the column scale (kcal 2 decimals,
 * grams 3). A value any component lacks is missing for the dish (`null`, 「データなし」): a partial sum would
 * read as complete. Values must be ≥ 0 and grams > 0 (the table's and validateDishes' bounds).
 */
export function dishNutrients(components: readonly { nutrients: CatalogNutrients; grams: number }[], grams: number): CatalogNutrients {
  const total = exactDecimal(grams);
  if (total.digits <= 0n) throw new RangeError(`dishNutrients: grams must be > 0, got ${grams}`);
  const result = {} as CatalogNutrients;
  for (const key of Object.keys(NUTRIENT_PLACES) as (keyof CatalogNutrients)[]) {
    if (components.length === 0 || components.some((component) => component.nutrients[key] === null)) {
      result[key] = null;
      continue;
    }
    // Σ value × grams as one fraction over a common power of ten.
    let scale = 0;
    const terms = components.map((component) => {
      const value = exactDecimal(component.nutrients[key]!);
      const weight = exactDecimal(component.grams);
      const term = { digits: value.digits * weight.digits, scale: value.scale + weight.scale };
      scale = Math.max(scale, term.scale);
      return term;
    });
    const sum = terms.reduce((acc, term) => acc + term.digits * 10n ** BigInt(scale - term.scale), 0n);
    // (sum / 10^scale) / (total.digits / 10^total.scale) × 10^places, the "/ 100 × 100" cancelling out.
    const places = NUTRIENT_PLACES[key];
    const numerator = sum * 10n ** BigInt(total.scale + places);
    const denominator = total.digits * 10n ** BigInt(scale);
    const rounded = (2n * numerator + denominator) / (2n * denominator);
    result[key] = Number(`${rounded}e-${places}`);
  }
  return result;
}

export const dishesData = data as Dishes;

/**
 * The file's canonical text: the header, then one dish per line with its keys
 * in a fixed order, so a drafted or corrected recipe is a one-line diff.
 */
export function formatDishes(dishes: Dishes): string {
  const ordered = (value: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((key) => key in value).map((key) => [key, value[key]]));
  const line = (dish: Dish) =>
    JSON.stringify({
      ...ordered(dish, DISH_KEYS),
      portion: ordered(dish.portion, PORTION_KEYS),
      components: dish.components.map((component) => ordered(component, COMPONENT_KEYS)),
    });
  return `{\n  "about": ${JSON.stringify(dishes.about)},\n  "dishes": [\n${dishes.dishes.map((dish) => `    ${line(dish)}`).join(",\n")}\n  ]\n}\n`;
}
