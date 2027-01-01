/**
 * MEXT importer (FOOD-11, DESIGN-8 3.1 and 5).
 *
 *   npx tsx scripts/foods/import-mext.ts --main <main.xlsx> --errata <errata.xlsx> \
 *     --retrieved-on <YYYY-MM-DD> [--out src/server/db/seed-data/mext-2023.json]
 *
 * Reads the main table (sheet 「表全体」) of the Standard Tables of Food
 * Composition in Japan (8th rev., 2023 supplement) and its errata workbook,
 * applies the errata, maps the cells and writes the seed data file. The
 * workbooks are data only: they are read with read-excel-file and nothing in
 * them is run. Columns are found by their INFOODS Tagname; a missing one, an
 * unreadable cell or an errata item that matches neither the wrong nor the
 * corrected value stops the import, and nothing is written.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import readExcelFile from "read-excel-file/node";

import type { CatalogNutrients } from "../../src/server/db/seed-data/foods";
import type { MextData, MextFood } from "../../src/server/db/seed-data/mext";

/** The two files the PO approved downloading (2027-01-01), from mext.go.jp/a_menu/syokuhinseibun/mext_00001.html. */
export const MEXT_FILE_URLS = {
  main: "https://www.mext.go.jp/content/20260327-mxt_kagsei-mext-000029402_02.xlsx",
  errata: "https://www.mext.go.jp/content/20260327-mxt_kagsei-mext-000029402_16.xlsx",
} as const;

const SOURCE = {
  slug: "mext-2023",
  kind: "table",
  titleJa: "日本食品標準成分表（八訂）増補2023年",
  titleEn: "Standard Tables of Food Composition in Japan (8th rev., 2023 suppl.), MEXT",
  edition: "8th revision, 2023 supplement (data of 2026-03-27)",
  url: "https://www.mext.go.jp/a_menu/syokuhinseibun/mext_00001.html",
  // The wording MEXT asks for (mext.go.jp/a_menu/syokuhinseibun/index.htm).
  citationJa: "日本食品標準成分表（八訂）増補2023年から引用",
} as const;

/** Steadum nutrient → the table column (DESIGN-8 3.1); sugar is derived, not read. */
const NUTRIENT_TAGS = {
  calories: "ENERC_KCAL",
  proteinG: "PROT-",
  fatG: "FAT-",
  carbG: "CHOCDF-",
  fiberG: "FIB-",
  saltG: "NACL_EQ",
} as const satisfies Partial<Record<keyof CatalogNutrients, string>>;

const READ_TAGS = [...Object.values(NUTRIENT_TAGS), "REFUSE"] as const;
type ReadTag = (typeof READ_TAGS)[number];

/** Errata items (項目等, spaces removed) that change what is imported. */
const ERRATA_ITEMS: Record<string, ReadTag | "name" | "remarks"> = {
  エネルギーkcal: "ENERC_KCAL",
  たんぱく質: "PROT-",
  脂質: "FAT-",
  炭水化物: "CHOCDF-",
  食物繊維総量: "FIB-",
  食塩相当量: "NACL_EQ",
  廃棄率: "REFUSE",
  食品名: "name",
  備考: "remarks",
};
/** 「各成分 / シート「本表」参照」: the whole row is corrected in the 本表 sheet. */
const WHOLE_ROW_ITEM = "各成分";

type Cell = string | number | boolean | Date | null;
type Rows = Cell[][];
type Workbook = { sheet: string; data: Rows }[];

type RawFood = { ref: string; group: string; name: string; remarks: string; cells: Record<ReadTag, Cell> };

/** Text with every space removed (the headers space out their letters, 「食　品　番　号」). */
const compact = (value: Cell | undefined) => (typeof value === "string" ? value.replace(/\s+/g, "") : value);

/** A cell as text for comparing: numbers and numeric text alike ("6.0" = 6), other text trimmed. */
function canonical(value: Cell | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const trimmed = String(value).trim();
  return /^\d+(\.\d+)?$/.test(trimmed) ? String(Number(trimmed)) : trimmed;
}

const same = (a: Cell | undefined, b: Cell | undefined) => canonical(a) === canonical(b);

function text(value: Cell | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

/** The row holding every label (spaces ignored) and the column of each. */
function findHeader(rows: Rows, labels: readonly string[], where: string): Record<string, number> {
  for (const row of rows) {
    const columns: Record<string, number> = {};
    row.forEach((cell, index) => {
      const label = compact(cell);
      if (typeof label === "string" && labels.includes(label) && columns[label] === undefined) columns[label] = index;
    });
    if (labels.every((label) => columns[label] !== undefined)) return columns;
  }
  throw new Error(where + ": no header row with " + labels.join(", "));
}

/** The Tagname row (「成分識別子」) and the column of each Tagname the import reads. */
function findTagColumns(rows: Rows, where: string): { rowIndex: number; nameColumn: number; tags: Record<ReadTag, number> } {
  const rowIndex = rows.findIndex((row) => row.some((cell) => compact(cell) === "成分識別子"));
  if (rowIndex < 0) throw new Error(where + ": no Tagname row (成分識別子)");
  const row = rows[rowIndex]!;
  const tags = {} as Record<ReadTag, number>;
  for (const tag of READ_TAGS) {
    const index = row.findIndex((cell) => typeof cell === "string" && cell.trim() === tag);
    if (index < 0) throw new Error(where + ": Tagname column " + tag + " is missing");
    tags[tag] = index;
  }
  return { rowIndex, nameColumn: row.findIndex((cell) => compact(cell) === "成分識別子"), tags };
}

/** Food rows (a five-digit 食品番号) of a sheet laid out like the main table. */
function readFoodRows(rows: Rows, where: string): { marker: string | null; food: RawFood }[] {
  const header = findHeader(rows, ["食品群", "食品番号", "備考"], where);
  const { rowIndex, nameColumn, tags } = findTagColumns(rows, where);
  const refColumn = header["食品番号"]!;
  const groupColumn = header["食品群"]!;
  const result: { marker: string | null; food: RawFood }[] = [];
  for (const row of rows.slice(rowIndex + 1)) {
    const ref = text(row[refColumn]).trim();
    if (ref === "" && row.every((cell) => text(cell).trim() === "")) continue;
    if (!/^\d{5}$/.test(ref)) throw new Error(where + ': unexpected 食品番号 "' + ref + '"');
    const cells = {} as Record<ReadTag, Cell>;
    for (const tag of READ_TAGS) cells[tag] = row[tags[tag]] ?? null;
    const marker = row.slice(0, groupColumn).find((cell) => cell === "誤" || cell === "正");
    result.push({
      marker: typeof marker === "string" ? marker : null,
      food: {
        ref,
        group: text(row[groupColumn]).trim(),
        name: text(row[nameColumn]).trim(),
        remarks: text(row[header["備考"]!]),
        cells,
      },
    });
  }
  return result;
}

function sheet(workbook: Workbook, name: string, file: string): Rows {
  const found = workbook.find((candidate) => candidate.sheet === name);
  if (!found) throw new Error(file + ": sheet 「" + name + "」 is missing");
  return found.data;
}

type ErrataCounts = MextData["errata"];

/** Aliases come only from 備考's 別名 lines, so a 備考 correction without 別名 changes nothing imported. */
const touchesAliases = (...values: Cell[]) => values.some((value) => text(value).includes("別名"));

/**
 * Replaces `wrong` with `right` in `current`, unless `current` already holds the correction. Either text
 * can contain the other (「ゆで」 → 「ゆで汁」, 「油： 4.1 g」 → 「油」), so the one that contains the other decides.
 */
function applyTextCorrection(current: string, wrong: string, right: string, where: string): { value: string; applied: boolean } {
  const hasRight = right === "" ? !current.includes(wrong) : current.includes(right);
  const hasWrong = wrong !== "" && wrong !== right && current.includes(wrong);
  // Holding the wrong text inside the corrected one is not a sign of the error.
  if (hasRight && (!hasWrong || right.includes(wrong))) return { value: current, applied: false };
  if (hasWrong) return { value: current.replace(wrong, right), applied: true };
  throw new Error(where + ": the main table holds neither the wrong nor the corrected text");
}

/** Applies the 本表 errata to `foods` in place and counts what it did. */
function applyErrata(foods: Map<string, RawFood>, errataBook: Workbook): ErrataCounts {
  const counts: ErrataCounts = { applied: 0, alreadyInMain: 0, notImported: 0 };
  const items = sheet(errataBook, "本表第2章", "errata");
  const columns = findHeader(items, ["変更対象", "食品番号", "項目等", "誤", "正"], "errata 本表第2章");
  const wholeRows = new Set<string>();

  for (const row of items) {
    const ref = text(row[columns["食品番号"]!]).trim();
    if (!/^\d{5}$/.test(ref) || !text(row[columns["変更対象"]!]).includes("本表")) continue;
    const food = foods.get(ref);
    if (!food) throw new Error("errata " + ref + ": not in the main table");
    const item = text(compact(row[columns["項目等"]!]));
    const wrong = row[columns["誤"]!] ?? null;
    const right = row[columns["正"]!] ?? null;
    if (item === WHOLE_ROW_ITEM) {
      wholeRows.add(ref);
      continue;
    }
    const field = ERRATA_ITEMS[item];
    if (!field || (field === "remarks" && !touchesAliases(wrong, right))) {
      counts.notImported += 1;
      continue;
    }
    if (field === "name" || field === "remarks") {
      const result = applyTextCorrection(food[field], text(wrong).trim(), text(right).trim(), "errata " + ref + " " + item);
      food[field] = result.value;
      counts[result.applied ? "applied" : "alreadyInMain"] += 1;
    } else if (same(food.cells[field], right)) {
      counts.alreadyInMain += 1;
    } else if (same(food.cells[field], wrong)) {
      food.cells[field] = right;
      counts.applied += 1;
    } else {
      throw new Error(
        "errata " + ref + " " + field + ': the main table has "' + canonical(food.cells[field]) + '", neither "' +
          canonical(wrong) + '" nor "' + canonical(right) + '"',
      );
    }
  }

  // Whole-row corrections: every field the import reads is compared and replaced together.
  const pairs = new Map<string, { wrong?: RawFood; right?: RawFood }>();
  const whole = errataBook.find((candidate) => candidate.sheet === "本表");
  if (whole) {
    for (const { marker, food } of readFoodRows(whole.data, "errata 本表")) {
      const pair = pairs.get(food.ref) ?? {};
      if (marker === "誤") pair.wrong = food;
      else if (marker === "正") pair.right = food;
      else throw new Error("errata 本表 " + food.ref + ": the row is neither 誤 nor 正");
      pairs.set(food.ref, pair);
    }
  }
  for (const ref of wholeRows) {
    if (!pairs.get(ref)?.right) throw new Error("errata " + ref + ": 各成分 points to the 本表 sheet, which has no 正 row for it");
  }
  for (const [ref, { wrong, right }] of pairs) {
    const food = foods.get(ref);
    if (!food) throw new Error("errata " + ref + ": not in the main table");
    if (!wrong || !right) throw new Error("errata 本表 " + ref + ": needs both a 誤 and a 正 row");
    const matches = (other: RawFood) =>
      other.name === food.name && same(other.remarks, food.remarks) && READ_TAGS.every((tag) => same(food.cells[tag], other.cells[tag]));
    if (matches(right)) counts.alreadyInMain += 1;
    else if (matches(wrong)) {
      food.name = right.name;
      food.remarks = right.remarks;
      food.cells = { ...right.cells };
      counts.applied += 1;
    } else throw new Error("errata 本表 " + ref + ": the main table row matches neither the 誤 nor the 正 row");
  }
  return counts;
}

/**
 * A table cell as a value (DESIGN-8 3.1): a number → the number, kept when
 * parenthesised (an estimate, but the table's value) or footnoted with † (measured by
 * the prescribed method, 「†は規定法による測定値」); Tr / (Tr) / (0) → 0;
 * 「-」 or blank → null (no data). Anything else stops the import.
 */
export function cellValue(value: Cell, where: string): number | null {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const cell = typeof value === "string" ? value.trim() : "?";
  if (cell === "" || cell === "-") return null;
  if (cell === "Tr" || cell === "(Tr)") return 0;
  const match = /^(\(?)(\d+(?:\.\d+)?)(\)?)†?$/.exec(cell);
  if (!match || match[1]!.length !== match[3]!.length) throw new Error(where + ': "' + String(value) + '" is not a value');
  return Number(match[2]);
}

/** Rounded to the DB column scale (kcal 2 decimals, grams 3). */
const round = (value: number, decimals: number) => Number(value.toFixed(decimals));

/** The 別名 listed in 備考 (「別名： a、b」); a following 「試料： …」 note on the same line ends the list. */
export function parseAliases(remarks: string): string[] {
  const aliases: string[] = [];
  for (const line of remarks.split(/\r?\n/)) {
    const match = /別名\s*[：:]\s*(.*)$/.exec(line);
    if (!match) continue;
    for (const part of match[1]!.split(/[、，,]/)) {
      if (/[：:]/.test(part)) break;
      const alias = part.trim();
      if (alias && !aliases.includes(alias)) aliases.push(alias);
    }
  }
  return aliases;
}

function toFood(raw: RawFood, counts: { negativeSugar: number }): MextFood {
  const value = (tag: ReadTag) => cellValue(raw.cells[tag], raw.ref + " " + tag);
  const grams = (tag: ReadTag) => {
    const n = value(tag);
    return n === null ? null : round(n, 3);
  };
  if (!/^\d{2}$/.test(raw.group)) throw new Error(raw.ref + ': unexpected 食品群 "' + raw.group + '"');
  if (raw.name === "") throw new Error(raw.ref + ": no 食品名");
  const kcal = value("ENERC_KCAL");
  const carbG = grams("CHOCDF-");
  const fiberG = grams("FIB-");
  // 糖質 = 炭水化物 − 食物繊維総量 (MEXT Q&A 7-3); below 0 is no data (Q&A 8-11), never clamped to 0.
  let sugarG: number | null = null;
  if (carbG !== null && fiberG !== null) {
    const difference = round(carbG - fiberG, 3);
    if (difference < 0) counts.negativeSugar += 1;
    else sugarG = difference;
  }
  return {
    ref: raw.ref,
    group: raw.group,
    officialName: raw.name,
    refuse: value("REFUSE"),
    aliases: parseAliases(raw.remarks),
    nutrients: {
      calories: kcal === null ? null : round(kcal, 2),
      proteinG: grams("PROT-"),
      fatG: grams("FAT-"),
      carbG,
      sugarG,
      fiberG,
      saltG: grams("NACL_EQ"),
    },
  };
}

function fileInfo(role: "main" | "errata", path: string) {
  const bytes = readFileSync(path);
  return { role, url: MEXT_FILE_URLS[role], bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** Reads both workbooks and returns the seed data, errata applied, sorted by 食品番号. */
export async function importMext(input: { mainPath: string; errataPath: string; retrievedOn: string }): Promise<MextData> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.retrievedOn)) throw new Error('--retrieved-on must be YYYY-MM-DD, got "' + input.retrievedOn + '"');
  const mainBook = (await readExcelFile(input.mainPath, { trim: false })) as Workbook;
  const errataBook = (await readExcelFile(input.errataPath, { trim: false })) as Workbook;

  const foods = new Map<string, RawFood>();
  for (const { food } of readFoodRows(sheet(mainBook, "表全体", "main table"), "main table 表全体")) {
    if (foods.has(food.ref)) throw new Error("main table: 食品番号 " + food.ref + " appears twice");
    foods.set(food.ref, food);
  }
  const errata = applyErrata(foods, errataBook);

  const counts = { negativeSugar: 0 };
  const imported = [...foods.values()].sort((a, b) => (a.ref < b.ref ? -1 : 1)).map((raw) => toFood(raw, counts));
  const keys = ["calories", "proteinG", "fatG", "carbG", "sugarG", "fiberG", "saltG"] as const;
  const missing = Object.fromEntries(
    keys.map((key) => [key, imported.filter((food) => food.nutrients[key] === null).length]),
  ) as MextData["summary"]["missing"];
  return {
    source: { ...SOURCE, retrievedOn: input.retrievedOn },
    files: [fileInfo("main", input.mainPath), fileInfo("errata", input.errataPath)],
    errata,
    summary: {
      foods: imported.length,
      missing,
      negativeSugarSetNull: counts.negativeSugar,
      foodsWithAliases: imported.filter((food) => food.aliases.length > 0).length,
      aliases: imported.reduce((sum, food) => sum + food.aliases.length, 0),
    },
    foods: imported,
  };
}

/** The data file: a readable header, then one food per line, so a new edition reads as a line-by-line diff. */
export function serializeMextData(data: MextData): string {
  const { foods, ...header } = data;
  const head = JSON.stringify(header, null, 2).replace(/\n}$/, "");
  return head + ',\n  "foods": [\n' + foods.map((food) => "    " + JSON.stringify(food)).join(",\n") + "\n  ]\n}\n";
}

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]!;
    const value = argv[i + 1];
    if (!key.startsWith("--") || value === undefined) throw new Error('unexpected argument "' + key + '"');
    args[key.slice(2)] = value;
  }
  for (const required of ["main", "errata", "retrieved-on"]) {
    if (!args[required]) throw new Error("--" + required + " is required");
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const out = resolve(args.out ?? "src/server/db/seed-data/mext-2023.json");
  const data = await importMext({ mainPath: args.main!, errataPath: args.errata!, retrievedOn: args["retrieved-on"]! });
  writeFileSync(out, serializeMextData(data));
  console.log(JSON.stringify({ out, errata: data.errata, summary: data.summary }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error("import-mext: " + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  });
}
