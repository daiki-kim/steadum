import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, describe, expect, it } from "vitest";

import { importMext, MEXT_FILE_URLS, serializeMextData } from "../../../scripts/foods/import-mext";
import { buildXlsx, type FixtureCell } from "../../support/xlsx";

/**
 * FOOD-11 (DESIGN-8 3.1, 5): the MEXT importer, run on a hand-made synthetic
 * pair of workbooks laid out like the real ones (header rows, a Tagname row,
 * 備考 last) but with ten invented foods and the columns in another order, so
 * columns are found by their Tagname and not by position.
 */

const dir = mkdtempSync(join(tmpdir(), "food11-mext-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Main table: the columns the importer reads, one it must ignore (VITC), in a non-table order.
const TAGS = ["REFUSE", "ENERC", "ENERC_KCAL", "NACL_EQ", "PROT-", "FAT-", "FIB-", "CHOCDF-", "VITC"] as const;
type Tag = (typeof TAGS)[number];

function headerRows(tags: readonly (string | null)[], marker = false): FixtureCell[][] {
  const lead = marker ? [null] : [];
  const blank = tags.map(() => null);
  return [
    [...lead, null, null, null, null, ...blank, "更新日：2026年1月1日"],
    [...lead, "食　品　群", "食　品　番　号", "索　引　番　号", "可　　食　　部　　100　g　当　た　り", ...blank, "備　　考"],
    [...lead, null, null, null, "食　品　名", "廃　棄　率", "エネルギー", ...blank.slice(2), null],
    [...lead, null, null, null, "単位", ...blank, null],
    [...lead, null, null, null, "成分識別子", ...tags, null],
  ];
}

type Food = { group: string; ref: string; name: string; remarks: string | null } & Record<Tag, FixtureCell>;

function foodRow(food: Food, tags: readonly (string | null)[] = TAGS, marker?: string): FixtureCell[] {
  return [
    ...(marker ? [marker] : []),
    food.group,
    food.ref,
    "0001",
    food.name,
    ...tags.map((tag) => (tag ? food[tag as Tag] : null)),
    food.remarks,
  ];
}

const base = { ENERC: 100, VITC: "(0)" } as const;
const FOODS: Food[] = [
  // Numbers as numbers and as text ("5.0"), an alias list in 備考.
  { group: "01", ref: "01901", name: "てすと穀　精白粒", remarks: "別名： テスト穀、ためし穀\r\n歩留り： 70～80 %", ...base, REFUSE: 0, ENERC_KCAL: 343, "PROT-": 12.7, "FAT-": "5.0", "CHOCDF-": 64.9, "FIB-": 7.4, NACL_EQ: 0 },
  // (Tr) and Tr are trace amounts: 0. A parenthesised (estimated) value is kept as the value.
  { group: "01", ref: "01902", name: "てすと麦　乾", remarks: null, ...base, REFUSE: 0, ENERC_KCAL: 346, "PROT-": "(11.3)", "FAT-": 4.1, "CHOCDF-": 69.7, "FIB-": "(Tr)", NACL_EQ: "Tr" },
  // (0): an estimated zero is data, 0. Its name is corrected by dropping a word (the corrected text is part of the wrong one).
  { group: "02", ref: "02901", name: "＜いも類＞　てすといも　塊根　生　皮つき", remarks: null, ...base, REFUSE: 20, ENERC_KCAL: 146, "PROT-": 3.5, "FAT-": 0.2, "CHOCDF-": 35.6, "FIB-": "(0)", NACL_EQ: "(0)" },
  // -: not measured, no data (NULL); sugar then has no data either.
  { group: "06", ref: "06901", name: "てすと菜　葉　生", remarks: null, ...base, REFUSE: 10, ENERC_KCAL: 18, "PROT-": 2.2, "FAT-": 0.4, "CHOCDF-": 3.1, "FIB-": "-", NACL_EQ: 0 },
  // 炭水化物 − 食物繊維 below zero: sugar is NULL, never clamped to 0. Its name already carries a correction
  // whose wrong text is part of the corrected one (ゆで → ゆで汁), so it must not be corrected again.
  { group: "06", ref: "06902", name: "てすと菜　葉　ゆで汁", remarks: null, ...base, REFUSE: 5, ENERC_KCAL: 23, "PROT-": 2.5, "FAT-": "Tr", "CHOCDF-": 0.5, "FIB-": 1.2, NACL_EQ: 0 },
  // The errata correct its kcal (244 → 241).
  { group: "11", ref: "11901", name: "＜畜肉類＞　てすとぶた　ばら　生", remarks: null, ...base, REFUSE: 0, ENERC_KCAL: 244, "PROT-": 15.4, "FAT-": 19.4, "CHOCDF-": 3.2, "FIB-": "(0)", NACL_EQ: 2.6 },
  // The errata list a correction the main table already carries.
  { group: "11", ref: "11902", name: "＜畜肉類＞　てすとハム", remarks: null, ...base, REFUSE: 0, ENERC_KCAL: 211, "PROT-": 18.6, "FAT-": 14.5, "CHOCDF-": 2, "FIB-": "(0)", NACL_EQ: 2.3 },
  // Corrected as a whole row in the errata's 本表 sheet (values and name).
  { group: "17", ref: "17901", name: "＜調味料類＞　てすとドレッシング　半固形状　全卵型", remarks: null, ...base, REFUSE: 0, ENERC_KCAL: 104, "PROT-": 1.2, "FAT-": 0.2, "CHOCDF-": "(24.3)", "FIB-": 1.7, NACL_EQ: 3.1 },
  // A blank kcal is no data; a † footnote keeps the value. 別名 written with a half-width colon and followed by another note.
  { group: "18", ref: "18901", name: "和風料理　てすと煮", remarks: "別名 : てすと煮物、試料： 市販品", ...base, REFUSE: 0, ENERC_KCAL: null, "PROT-": 6.9, "FAT-": 11.3, "CHOCDF-": 22.3, "FIB-": "1.5†", NACL_EQ: 1.2 },
  // The errata add an alias in 備考; a ビタミンC correction is not imported.
  { group: "07", ref: "07901", name: "てすとかんきつ　生", remarks: "別名： ひとつめ\r\n(100 g：80.0mL、100 mL：125.0g)", ...base, REFUSE: 20, ENERC_KCAL: 49, "PROT-": 0.7, "FAT-": 0.1, "CHOCDF-": 12, "FIB-": 1, NACL_EQ: 0 },
];

const corrected17901: Food = { ...FOODS[7]!, name: "＜調味料類＞　てすとドレッシング　半固体状　全卵型", ENERC_KCAL: 116, "CHOCDF-": 27.6 };

function mainWorkbook(tags: readonly (string | null)[] = TAGS): Uint8Array {
  // 18901 before 07901: the output is sorted by 食品番号 whatever the sheet order.
  return buildXlsx([
    { name: "表全体", rows: [...headerRows(tags), ...FOODS.map((food) => foodRow(food, tags))] },
    { name: "1穀類", rows: [["the per-group copies are not read"]] },
  ]);
}

const errataHeader: FixtureCell[][] = [
  ["日本食品標準成分表（八訂）増補2023年　正誤", null, null, null, null, null, null, null, null],
  [null, null, null, null, null, null, null, null, null],
  [null, null, null, null, null, null, null, null, "令和8年1月1日"],
  ["変更対象", "頁", "食品番号", "索引番号", "食品名等", "項目等", "誤", "正", "備考"],
];
const target = "（八訂）増補2023年本表";

function errataWorkbook(items: FixtureCell[][] = ERRATA_ITEMS): Uint8Array {
  return buildXlsx([
    { name: "本表第1章", rows: [...errataHeader, [target, "表12", "06901", "-", "てすと菜", "調理に用いた水", "5倍", "6倍", null]] },
    { name: "本表第2章", rows: [...errataHeader, ...items] },
    {
      name: "本表",
      rows: [...headerRows(TAGS, true), foodRow(FOODS[7]!, TAGS, "誤"), foodRow(corrected17901, TAGS, "正")],
    },
    { name: "ア第2章", rows: [...errataHeader, ["（八訂）増補2023年 アミノ酸成分表編", "第1表", "01901", "0001", "てすと穀", "備考", "a", "b", null]] },
  ]);
}

const ERRATA_ITEMS: FixtureCell[][] = [
  [target, null, "11901", "9001", "＜畜肉類＞　てすとぶた　ばら　生", "エネルギー　kcal", 244, 241, null],
  [target, null, "11902", "9002", "＜畜肉類＞　てすとハム", "食物繊維総量", 0, "(0)", null],
  [target, null, "17901", "9003", "＜調味料類＞　てすとドレッシング", "各成分", "シート「本表」参照", null, null],
  [target, null, "07901", "9004", "てすとかんきつ　生", "備考", "別名： ひとつめ", "別名： ひとつめ、ふたつめ", null],
  [target, null, "07901", "9004", "てすとかんきつ　生", "ビタミンC", 30, 32, null],
  [target, null, "06902", "9005", "てすと菜　葉　ゆで", "食品名", "ゆで", "ゆで汁", null],
  [target, null, "02901", "9006", "＜いも類＞　てすといも", "食品名", "生　皮つき", "生", null],
];

function files(name: string, main: Uint8Array, errata: Uint8Array) {
  const mainPath = join(dir, `${name}-main.xlsx`);
  const errataPath = join(dir, `${name}-errata.xlsx`);
  writeFileSync(mainPath, main);
  writeFileSync(errataPath, errata);
  return { mainPath, errataPath, retrievedOn: "2027-01-02" };
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("the MEXT importer on the synthetic fixture (FOOD-11)", () => {
  const main = mainWorkbook();
  const errata = errataWorkbook();
  const input = files("ok", main, errata);

  it("imports every food once, sorted by 食品番号", async () => {
    const data = await importMext(input);
    expect(data.foods.map((food) => food.ref)).toEqual([
      "01901", "01902", "02901", "06901", "06902", "07901", "11901", "11902", "17901", "18901",
    ]);
  });

  it("maps numbers, Tr, (Tr), (0), - and blanks per DESIGN-8 3.1 and derives sugar", async () => {
    const byRef = new Map((await importMext(input)).foods.map((food) => [food.ref, food]));
    expect(byRef.get("01901")!.nutrients).toEqual({ calories: 343, proteinG: 12.7, fatG: 5, carbG: 64.9, sugarG: 57.5, fiberG: 7.4, saltG: 0 });
    expect(byRef.get("01902")!.nutrients).toMatchObject({ proteinG: 11.3, fiberG: 0, saltG: 0, sugarG: 69.7 });
    expect(byRef.get("02901")!.nutrients).toMatchObject({ fiberG: 0, saltG: 0, sugarG: 35.6 });
    expect(byRef.get("06901")!.nutrients).toMatchObject({ carbG: 3.1, fiberG: null, sugarG: null });
    // 0.5 − 1.2 < 0: no data, not 0.
    expect(byRef.get("06902")!.nutrients).toMatchObject({ fatG: 0, carbG: 0.5, fiberG: 1.2, sugarG: null });
    expect(byRef.get("18901")!.nutrients).toMatchObject({ calories: null, fiberG: 1.5, sugarG: 20.8 });
    expect(byRef.get("02901")!.refuse).toBe(20);
  });

  it("applies the errata: a value, a whole row with its name, an alias, a name shortened; keeps what is already corrected", async () => {
    const data = await importMext(input);
    const byRef = new Map(data.foods.map((food) => [food.ref, food]));
    expect(byRef.get("11901")!.nutrients.calories).toBe(241);
    expect(byRef.get("11902")!.nutrients.fiberG).toBe(0);
    expect(byRef.get("17901")!.officialName).toBe("＜調味料類＞　てすとドレッシング　半固体状　全卵型");
    expect(byRef.get("17901")!.nutrients).toMatchObject({ calories: 116, carbG: 27.6, sugarG: 25.9 });
    expect(byRef.get("07901")!.aliases).toEqual(["ひとつめ", "ふたつめ"]);
    expect(byRef.get("06902")!.officialName).toBe("てすと菜　葉　ゆで汁");
    expect(byRef.get("02901")!.officialName).toBe("＜いも類＞　てすといも　塊根　生");
    expect(data.errata).toEqual({ applied: 4, alreadyInMain: 2, notImported: 1 });
  });

  it("reads 別名 from 備考 and nothing else of it", async () => {
    const byRef = new Map((await importMext(input)).foods.map((food) => [food.ref, food]));
    expect(byRef.get("01901")!.aliases).toEqual(["テスト穀", "ためし穀"]);
    expect(byRef.get("18901")!.aliases).toEqual(["てすと煮物"]);
    expect(byRef.get("01902")!.aliases).toEqual([]);
  });

  it("records the source with its citation and each file's URL, size and SHA-256", async () => {
    const data = await importMext(input);
    expect(data.source).toMatchObject({
      slug: "mext-2023",
      kind: "table",
      titleJa: "日本食品標準成分表（八訂）増補2023年",
      citationJa: "日本食品標準成分表（八訂）増補2023年から引用",
      retrievedOn: "2027-01-02",
    });
    expect(data.files).toEqual([
      { role: "main", url: MEXT_FILE_URLS.main, bytes: main.byteLength, sha256: sha256(main) },
      { role: "errata", url: MEXT_FILE_URLS.errata, bytes: errata.byteLength, sha256: sha256(errata) },
    ]);
    expect(data.summary).toMatchObject({ foods: 10, negativeSugarSetNull: 1, foodsWithAliases: 3, aliases: 5 });
    expect(data.summary.missing).toEqual({ calories: 1, proteinG: 0, fatG: 0, carbG: 0, sugarG: 2, fiberG: 1, saltG: 0 });
  });

  it("writes the same bytes on every run, one food per line", async () => {
    const first = serializeMextData(await importMext(input));
    const second = serializeMextData(await importMext(input));
    expect(second).toBe(first);
    const lines = first.split("\n");
    expect(lines.filter((line) => line.startsWith('    {"ref":'))).toHaveLength(10);
    expect(JSON.parse(first).foods).toHaveLength(10);
  });

  it("fails on a missing Tagname column, naming it", async () => {
    const broken = files("no-fib", mainWorkbook(TAGS.map((tag) => (tag === "FIB-" ? null : tag))), errata);
    await expect(importMext(broken)).rejects.toThrow(/Tagname column FIB- is missing/);
  });

  it("fails on an errata item the main table matches neither before nor after", async () => {
    const conflict = files("conflict", main, errataWorkbook([[target, null, "11901", "9001", "x", "エネルギー　kcal", 250, 260, null]]));
    await expect(importMext(conflict)).rejects.toThrow(/errata 11901 ENERC_KCAL/);
  });

  it("fails on an unreadable cell instead of guessing a value", async () => {
    const odd = FOODS.map((food) => (food.ref === "01901" ? { ...food, "FAT-": "5.0*" } : food));
    const bytes = buildXlsx([{ name: "表全体", rows: [...headerRows(TAGS), ...odd.map((food) => foodRow(food))] }]);
    await expect(importMext(files("odd", bytes, errata))).rejects.toThrow(/01901 FAT-: "5.0\*"/);
  });

  it("as a script, exits non-zero on a missing Tagname column and writes nothing", async () => {
    const broken = files("cli", mainWorkbook(TAGS.map((tag) => (tag === "PROT-" ? null : tag))), errata);
    const out = join(dir, "cli-out.json");
    const run = promisify(execFile)(
      "node_modules/.bin/tsx",
      ["scripts/foods/import-mext.ts", "--main", broken.mainPath, "--errata", broken.errataPath, "--retrieved-on", "2027-01-02", "--out", out],
      { cwd: process.cwd() },
    );
    await expect(run).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/Tagname column PROT- is missing/) });
    expect(existsSync(out)).toBe(false);
  });
});
