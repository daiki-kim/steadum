import { SERVING_KINDS, SERVING_LABEL_MAX, SERVING_QUANTITY_DECIMALS, SERVING_QUANTITY_MAX, SERVINGS_PER_FOOD_MAX, hasAtMostDecimals, type ServingKind } from "@/shared/foods";

import { mextData } from "./mext";
import { MEXT_TWINS } from "./twins";
// The import attribute is what Node's own ESM loader requires (Playwright's global setup seeds through it).
import data from "./mext-2023.portions.json" with { type: "json" };

/**
 * Natural portions of the MEXT table foods (DESIGN-8 3.1, FOOD-14): 「1個」
 * 「茶碗1杯」「大さじ1」 with the grams of edible part they weigh, one entry
 * per 食品番号, sorted. The tables have no portions, so every one is an
 * estimate drafted in a Claude Code session from the official name, food
 * group and refuse rate, reviewed in a PR, and stored and shown as such
 * (`provenance = 'estimate'`, 「約」). Nothing here is a nutrient value:
 * `validateMextPortions` rejects every number but a portion's grams.
 *
 * A seed twin keeps the seed's own portions (twins.ts), so it has no entry.
 */
export type MextPortion = {
  kind: ServingKind;
  /** Japanese label (「1個」「コップ1杯」). */
  label: string;
  labelEn: string;
  /** Edible grams of one portion (the tables are per 100 g of edible part). */
  grams: number;
};

export type MextPortionEntry = {
  /** 食品番号 of the food in mext-2023.json. */
  ref: string;
  portions: MextPortion[];
};

export type MextPortions = { about: string; foods: MextPortionEntry[] };

const FILE_KEYS = ["about", "foods"];
const ENTRY_KEYS = ["ref", "portions"];
const PORTION_KEYS = ["kind", "label", "labelEn", "grams"];

export type PortionContext = {
  /** Every 食品番号 of the table. */
  refs: readonly string[];
  /** 食品番号 of the seed twins, which keep the seed's portions. */
  twins: ReadonlySet<string>;
};

/** Paths of every number outside a portion's `grams`, and of every boolean or null, anywhere in `value`. */
function nonText(value: unknown, path: string, key: string, found: string[]): void {
  if (typeof value === "string") return;
  if (typeof value === "number" && key === "grams" && /^\$\.foods\[\d+\]\.portions\[\d+\]\.grams$/.test(path)) return;
  if (Array.isArray(value)) value.forEach((item, i) => nonText(item, `${path}[${i}]`, "", found));
  else if (value !== null && typeof value === "object") for (const [name, item] of Object.entries(value)) nonText(item, `${path}.${name}`, name, found);
  else found.push(`${path}: ${typeof value === "number" ? "number" : String(value)} field (only a portion's grams is a number)`);
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value === value.trim();

/**
 * Every reason `raw` is not a valid portions file for `context` (empty when
 * it is): a number anywhere but a portion's grams (so no nutrient can come in
 * through it), a boolean or null; an unknown key; an unknown, repeated or
 * unsorted 食品番号, or a seed twin's; no portion or more than
 * SERVINGS_PER_FOOD_MAX; an unknown kind; a blank, too long or repeated label;
 * grams that are not > 0 and ≤ SERVING_QUANTITY_MAX with at most
 * SERVING_QUANTITY_DECIMALS decimals (the bounds of a conversion candidate).
 */
export function validateMextPortions(raw: unknown, context: PortionContext): string[] {
  const errors: string[] = [];
  nonText(raw, "$", "", errors);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [...errors, "$: not an object"];
  for (const key of Object.keys(raw)) if (!FILE_KEYS.includes(key)) errors.push(`$.${key}: unknown key`);
  if (!text((raw as { about?: unknown }).about)) errors.push("$.about: missing or blank");
  const entries = (raw as { foods?: unknown }).foods;
  if (!Array.isArray(entries)) return [...errors, "$.foods: not a list"];

  const known = new Set(context.refs);
  const seen = new Set<string>();
  let previous = "";
  entries.forEach((entry: unknown, i) => {
    const at = `$.foods[${i}]`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return void errors.push(`${at}: not an object`);
    const e = entry as Record<string, unknown>;
    for (const key of Object.keys(e)) if (!ENTRY_KEYS.includes(key)) errors.push(`${at}.${key}: unknown key`);
    const ref = text(e.ref) ? e.ref : "";
    if (ref === "") errors.push(`${at}.ref: missing or blank`);
    const label = `${at} (${ref})`;
    if (ref !== "") {
      if (!known.has(ref)) errors.push(`${label}: no such 食品番号`);
      if (context.twins.has(ref)) errors.push(`${label}: a seed twin keeps the seed's portions`);
      if (seen.has(ref)) errors.push(`${label}: repeated`);
      else if (ref < previous) errors.push(`${label}: not sorted by 食品番号`);
      seen.add(ref);
      previous = ref > previous ? ref : previous;
    }
    const portions = e.portions;
    if (!Array.isArray(portions) || portions.length === 0 || portions.length > SERVINGS_PER_FOOD_MAX) {
      return void errors.push(`${label}.portions: 1 to ${SERVINGS_PER_FOOD_MAX} portions`);
    }
    const labels = new Set<string>();
    portions.forEach((portion: unknown, j) => {
      const pat = `${label}.portions[${j}]`;
      if (portion === null || typeof portion !== "object" || Array.isArray(portion)) return void errors.push(`${pat}: not an object`);
      const p = portion as Record<string, unknown>;
      for (const key of Object.keys(p)) if (!PORTION_KEYS.includes(key)) errors.push(`${pat}.${key}: unknown key`);
      if (!(SERVING_KINDS as readonly unknown[]).includes(p.kind)) errors.push(`${pat}.kind: one of ${SERVING_KINDS.join(", ")}`);
      for (const key of ["label", "labelEn"] as const) {
        const value = p[key];
        if (!text(value)) errors.push(`${pat}.${key}: missing or blank`);
        else if (value.length > SERVING_LABEL_MAX) errors.push(`${pat}.${key}: longer than ${SERVING_LABEL_MAX}`);
      }
      if (typeof p.label === "string") {
        if (labels.has(p.label)) errors.push(`${pat}.label: 「${p.label}」 repeated`);
        labels.add(p.label);
      }
      const grams = p.grams;
      if (typeof grams !== "number" || !Number.isFinite(grams)) errors.push(`${pat}.grams: missing or not a number`);
      else if (grams <= 0 || grams > SERVING_QUANTITY_MAX) errors.push(`${pat}.grams: must be > 0 and at most ${SERVING_QUANTITY_MAX}`);
      else if (!hasAtMostDecimals(grams, SERVING_QUANTITY_DECIMALS)) errors.push(`${pat}.grams: more than ${SERVING_QUANTITY_DECIMALS} decimals`);
    });
  });
  return errors;
}

export const mextPortions = data as MextPortions;

/**
 * The file's canonical text: the header, then one food per line with its keys
 * in a fixed order, so a drafted or corrected portion is a one-line diff.
 */
export function formatMextPortions(portions: MextPortions): string {
  const portion = (p: MextPortion) => Object.fromEntries(PORTION_KEYS.filter((key) => key in p).map((key) => [key, p[key as keyof MextPortion]]));
  const line = (entry: MextPortionEntry) => JSON.stringify({ ref: entry.ref, portions: entry.portions.map(portion) });
  return `{\n  "about": ${JSON.stringify(portions.about)},\n  "foods": [\n${portions.foods.map((entry) => `    ${line(entry)}`).join(",\n")}\n  ]\n}\n`;
}

/** The context the committed portions are checked in: the committed tables and the seed twins. */
export function seedPortionContext(refs: readonly string[] = mextData.foods.map((food) => food.ref)): PortionContext {
  return { refs, twins: new Set(Object.values(MEXT_TWINS)) };
}
