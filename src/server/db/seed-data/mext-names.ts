import { FOOD_NAME_MAX } from "@/shared/foods";
import { normalizeSearch } from "@/shared/search";

import { catalogFoods } from "./foods";
import { mextData } from "./mext";
import { MEXT_TWINS } from "./twins";
// The import attribute is what Node's own ESM loader requires (Playwright's global setup seeds through it).
import data from "./mext-2023.names.json" with { type: "json" };

/**
 * Display names of the MEXT table foods (DESIGN-8 3.1, 3.5, FOOD-13): the
 * everyday name shown and typed (「ごはん(精白米)」), an English name, a
 * hiragana reading of a kanji name and everyday aliases, one entry per
 * 食品番号, sorted. Drafted in a Claude Code session from the official name and
 * food group and reviewed in a PR; nothing here is a nutrient value, and
 * `validateMextNames` rejects any number in the file.
 */
export type MextName = {
  /** 食品番号 of the food in mext-2023.json. */
  ref: string;
  name: string;
  nameEn: string;
  /** Hiragana reading of the name's words before its brackets, for a name with kanji. */
  reading?: string;
  /** Everyday Japanese words for the food that are not its name, the table's name or a 別名. */
  aliases?: string[];
  /** Other common English names. */
  aliasesEn?: string[];
};

export type MextNames = { about: string; foods: MextName[] };

const FILE_KEYS = ["about", "foods"];
const ENTRY_KEYS = ["ref", "name", "nameEn", "reading", "aliases", "aliasesEn"];
const REQUIRED = ["ref", "name", "nameEn"];
export const NAME_ALIASES_MAX = 4;
export const NAME_ALIASES_EN_MAX = 3;
const HIRAGANA = /^[ぁ-ゖー]+$/u;

export type NameContext = {
  /** Every 食品番号 of the table, each needing one entry. */
  refs: readonly string[];
  /** Seed twins (食品番号 → the seed food's names): the entry repeats them. */
  twins: ReadonlyMap<string, { name: string; nameEn: string }>;
  /** Names of the other common foods, which a table food's name must not repeat. */
  otherNames: readonly { name: string; nameEn: string }[];
};

/** Paths of every number (or boolean, or null) anywhere in `value`: a names file holds text only. */
function nonText(value: unknown, path: string, found: string[]): void {
  if (typeof value === "string") return;
  if (Array.isArray(value)) value.forEach((item, i) => nonText(item, `${path}[${i}]`, found));
  else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) nonText(item, `${path}.${key}`, found);
  else found.push(`${path}: ${typeof value === "number" ? "number" : String(value)} field (names hold text only)`);
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value === value.trim();

/**
 * Every reason `raw` is not a valid names file for `context` (empty when it
 * is): a number, boolean or null anywhere; a key other than the known ones;
 * a missing, unknown, repeated or unsorted 食品番号; a blank or too long name;
 * a reading that is not hiragana; too many aliases; a twin whose names differ
 * from the seed's; a name (Japanese or English) that another common food
 * already has, compared as searches compare them.
 */
export function validateMextNames(raw: unknown, context: NameContext): string[] {
  const errors: string[] = [];
  nonText(raw, "$", errors);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [...errors, "$: not an object"];
  for (const key of Object.keys(raw)) if (!FILE_KEYS.includes(key)) errors.push(`$.${key}: unknown key`);
  const entries = (raw as { foods?: unknown }).foods;
  if (!Array.isArray(entries)) return [...errors, "$.foods: not a list"];

  const known = new Set(context.refs);
  const seen = new Set<string>();
  const names = new Map<string, string>();
  const namesEn = new Map<string, string>();
  for (const other of context.otherNames) {
    names.set(normalizeSearch(other.name), "another common food");
    namesEn.set(normalizeSearch(other.nameEn), "another common food");
  }
  // A twin keeps the seed's names, so they are taken before any entry is read: a table food drafted with a
  // twin's name fails whether it sorts before or after the twin.
  const twinLabel = (ref: string) => `seed twin ${ref}`;
  for (const [ref, twin] of context.twins) {
    names.set(normalizeSearch(twin.name), twinLabel(ref));
    namesEn.set(normalizeSearch(twin.nameEn), twinLabel(ref));
  }
  let previous = "";
  entries.forEach((entry: unknown, i) => {
    const at = `$.foods[${i}]`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return void errors.push(`${at}: not an object`);
    const e = entry as Record<string, unknown>;
    for (const key of Object.keys(e)) if (!ENTRY_KEYS.includes(key)) errors.push(`${at}.${key}: unknown key`);
    for (const key of REQUIRED) if (!text(e[key])) errors.push(`${at}.${key}: missing or blank`);
    const ref = typeof e.ref === "string" ? e.ref : "";
    const label = `${at} (${ref})`;
    if (ref !== "") {
      if (!known.has(ref)) errors.push(`${label}: no such 食品番号`);
      if (seen.has(ref)) errors.push(`${label}: repeated`);
      else if (ref < previous) errors.push(`${label}: not sorted by 食品番号`);
      seen.add(ref);
      previous = ref > previous ? ref : previous;
    }
    for (const key of ["name", "nameEn"] as const) {
      const value = e[key];
      if (typeof value !== "string") continue;
      if (value.length > FOOD_NAME_MAX) errors.push(`${label}.${key}: longer than ${FOOD_NAME_MAX}`);
      const normalized = normalizeSearch(value);
      if (normalized === "") errors.push(`${label}.${key}: nothing searchable`);
      const taken = (key === "name" ? names : namesEn).get(normalized);
      if (taken !== undefined && taken !== twinLabel(ref)) errors.push(`${label}.${key}: 「${value}」 is also the name of ${taken}`);
      else if (taken === undefined) (key === "name" ? names : namesEn).set(normalized, ref);
    }
    const twin = context.twins.get(ref);
    if (twin && (e.name !== twin.name || e.nameEn !== twin.nameEn)) errors.push(`${label}: a seed twin keeps the seed's names (${twin.name} / ${twin.nameEn})`);
    if (e.reading !== undefined && !(typeof e.reading === "string" && HIRAGANA.test(e.reading))) errors.push(`${label}.reading: not hiragana`);
    for (const [key, max] of [["aliases", NAME_ALIASES_MAX], ["aliasesEn", NAME_ALIASES_EN_MAX]] as const) {
      const list = e[key];
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.length === 0 || list.length > max) errors.push(`${label}.${key}: 1 to ${max} texts`);
      else list.forEach((alias, j) => {
        if (!text(alias) || normalizeSearch(alias) === "") errors.push(`${label}.${key}[${j}]: blank`);
      });
    }
  });
  for (const ref of context.refs) if (!seen.has(ref)) errors.push(`$.foods: no entry for 食品番号 ${ref}`);
  return errors;
}

export const mextNames = data as MextNames;

/**
 * The file's canonical text: the header, then one entry per line with its keys
 * in a fixed order, so a drafted or corrected name is a one-line diff.
 */
export function formatMextNames(names: MextNames): string {
  const line = (entry: MextName) =>
    JSON.stringify(Object.fromEntries(ENTRY_KEYS.filter((key) => key in entry).map((key) => [key, entry[key as keyof MextName]])));
  return `{\n  "about": ${JSON.stringify(names.about)},\n  "foods": [\n${names.foods.map((entry) => `    ${line(entry)}`).join(",\n")}\n  ]\n}\n`;
}

/** The context the committed names are checked in: the committed tables, the seed twins and the other seed foods. */
export function seedNameContext(refs: readonly string[] = mextData.foods.map((food) => food.ref)): NameContext {
  const bySlug = new Map(catalogFoods.map((food) => [food.slug, food]));
  const twins = new Map(Object.entries(MEXT_TWINS).map(([slug, ref]) => [ref, { name: bySlug.get(slug)!.name, nameEn: bySlug.get(slug)!.nameEn }]));
  const otherNames = catalogFoods.filter((food) => MEXT_TWINS[food.slug] === undefined).map(({ name, nameEn }) => ({ name, nameEn }));
  return { refs, twins, otherNames };
}
