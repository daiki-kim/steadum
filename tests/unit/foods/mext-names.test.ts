import { describe, expect, it } from "vitest";

import { catalogFoodRows } from "@/server/db/seed";
import { catalogFoods } from "@/server/db/seed-data/foods";
import { mextData } from "@/server/db/seed-data/mext";
import { formatMextNames, mextNames, seedNameContext, validateMextNames, type NameContext } from "@/server/db/seed-data/mext-names";
import { MEXT_TWINS } from "@/server/db/seed-data/twins";

/**
 * FOOD-13 (DESIGN-8 3.1, 5): display names, readings, aliases and English
 * names of the table foods, drafted in a Claude Code session and committed as
 * mext-2023.names.json. The validator keeps the file to names: it rejects any
 * number, so no nutrient value can come in through it.
 */

const CONTEXT: NameContext = {
  refs: ["01001", "01002", "01088"],
  twins: new Map([["01088", { name: "ごはん(精白米)", nameEn: "Cooked white rice" }]]),
  otherNames: [{ name: "牛乳(普通牛乳)", nameEn: "Whole milk" }],
};

const valid = () => ({
  about: "names",
  foods: [
    { ref: "01001", name: "アマランサス(玄穀)", nameEn: "Amaranth, whole grain" },
    { ref: "01002", name: "粟(精白粒)", nameEn: "Foxtail millet, polished", reading: "あわ", aliases: ["あわ"], aliasesEn: ["millet"] },
    { ref: "01088", name: "ごはん(精白米)", nameEn: "Cooked white rice", aliases: ["ごはん"], aliasesEn: ["rice"] },
  ],
});

type Entry = Record<string, unknown>;
const withEntry = (i: number, change: (entry: Entry) => void) => {
  const file = valid();
  change(file.foods[i] as Entry);
  return file;
};

describe("validateMextNames (FOOD-13)", () => {
  it("accepts a well-formed file", () => {
    expect(validateMextNames(valid(), CONTEXT)).toEqual([]);
  });

  it("rejects a number field anywhere: an added nutrient, a numeric name, alias or header", () => {
    expect(validateMextNames(withEntry(0, (e) => (e.calories = 343)), CONTEXT)).toEqual(
      expect.arrayContaining(["$.foods[0].calories: number field (names hold text only)", "$.foods[0].calories: unknown key"]),
    );
    expect(validateMextNames(withEntry(1, (e) => (e.name = 7)), CONTEXT)).toContain("$.foods[1].name: number field (names hold text only)");
    expect(validateMextNames(withEntry(1, (e) => (e.aliases = ["あわ", 100])), CONTEXT)).toContain("$.foods[1].aliases[1]: number field (names hold text only)");
    expect(validateMextNames({ ...valid(), about: 1 }, CONTEXT)).toContain("$.about: number field (names hold text only)");
    // Not only numbers: a boolean or a null is no name either.
    expect(validateMextNames(withEntry(0, (e) => (e.reading = null)), CONTEXT)).toContain("$.foods[0].reading: null field (names hold text only)");
  });

  it("rejects a nutrient written as text through the key check", () => {
    expect(validateMextNames(withEntry(0, (e) => (e.proteinG = "12.7")), CONTEXT)).toEqual(["$.foods[0].proteinG: unknown key"]);
    expect(validateMextNames({ ...valid(), summary: "x" }, CONTEXT)).toEqual(["$.summary: unknown key"]);
  });

  it("needs one entry per 食品番号 of the table, sorted, and no other", () => {
    const missing = valid();
    missing.foods.splice(1, 1);
    expect(validateMextNames(missing, CONTEXT)).toEqual(["$.foods: no entry for 食品番号 01002"]);
    const unknown = withEntry(0, (e) => (e.ref = "00000"));
    expect(validateMextNames(unknown, CONTEXT)).toEqual(["$.foods[0] (00000): no such 食品番号", "$.foods: no entry for 食品番号 01001"]);
    const unsorted = valid();
    unsorted.foods.reverse();
    expect(validateMextNames(unsorted, CONTEXT)).toEqual(["$.foods[1] (01002): not sorted by 食品番号", "$.foods[2] (01001): not sorted by 食品番号"]);
    const repeated = valid();
    repeated.foods.splice(2, 0, { ...repeated.foods[1]!, name: "粟(別)", nameEn: "Millet, other" });
    expect(validateMextNames(repeated, CONTEXT)).toEqual(["$.foods[2] (01002): repeated"]);
  });

  it("needs a name and an English name on every entry", () => {
    expect(validateMextNames(withEntry(0, (e) => delete e.nameEn), CONTEXT)).toEqual(["$.foods[0].nameEn: missing or blank"]);
    expect(validateMextNames(withEntry(0, (e) => (e.name = " ")), CONTEXT)).toEqual(
      expect.arrayContaining(["$.foods[0].name: missing or blank", "$.foods[0] (01001).name: nothing searchable"]),
    );
    expect(validateMextNames(withEntry(0, (e) => (e.name = "あ".repeat(121))), CONTEXT)).toEqual(["$.foods[0] (01001).name: longer than 120"]);
  });

  it("rejects a name another common food has, as searches compare names", () => {
    // Half-width katakana and a space instead of the brackets: the same name once normalized.
    expect(validateMextNames(withEntry(1, (e) => (e.name = "ｱﾏﾗﾝｻｽ 玄穀")), CONTEXT)).toEqual([
      "$.foods[1] (01002).name: 「ｱﾏﾗﾝｻｽ 玄穀」 is also the name of 01001",
    ]);
    expect(validateMextNames(withEntry(1, (e) => (e.nameEn = "WHOLE MILK")), CONTEXT)).toEqual([
      "$.foods[1] (01002).nameEn: 「WHOLE MILK」 is also the name of another common food",
    ]);
  });

  it("rejects a table food drafted with a seed twin's name, the error on that food, wherever it sorts", () => {
    // 01002 sorts before the twin 01088: the twin's names are taken before any entry is read.
    expect(validateMextNames(withEntry(1, (e) => (e.name = "ごはん 精白米")), CONTEXT)).toEqual([
      "$.foods[1] (01002).name: 「ごはん 精白米」 is also the name of seed twin 01088",
    ]);
    expect(validateMextNames(withEntry(1, (e) => (e.nameEn = "cooked white rice")), CONTEXT)).toEqual([
      "$.foods[1] (01002).nameEn: 「cooked white rice」 is also the name of seed twin 01088",
    ]);
    // A twin sorting first (01001 here) is no different.
    const twinFirst: NameContext = { ...CONTEXT, twins: new Map([["01001", { name: "アマランサス(玄穀)", nameEn: "Amaranth, whole grain" }]]) };
    expect(validateMextNames(withEntry(1, (e) => (e.name = "アマランサス（玄穀）")), twinFirst)).toEqual([
      "$.foods[1] (01002).name: 「アマランサス（玄穀）」 is also the name of seed twin 01001",
    ]);
  });

  it("keeps a seed twin's names as the seed has them", () => {
    expect(validateMextNames(withEntry(2, (e) => (e.name = "白米ごはん")), CONTEXT)).toEqual([
      "$.foods[2] (01088): a seed twin keeps the seed's names (ごはん(精白米) / Cooked white rice)",
    ]);
  });

  it("takes a hiragana reading and 1 to 4 (English: 3) non-blank aliases", () => {
    expect(validateMextNames(withEntry(1, (e) => (e.reading = "アワ")), CONTEXT)).toEqual(["$.foods[1] (01002).reading: not hiragana"]);
    expect(validateMextNames(withEntry(1, (e) => (e.aliases = [])), CONTEXT)).toEqual(["$.foods[1] (01002).aliases: 1 to 4 texts"]);
    expect(validateMextNames(withEntry(1, (e) => (e.aliases = ["a", "b", "c", "d", "e"])), CONTEXT)).toEqual(["$.foods[1] (01002).aliases: 1 to 4 texts"]);
    expect(validateMextNames(withEntry(1, (e) => (e.aliasesEn = ["a", "b", "c", "d"])), CONTEXT)).toEqual(["$.foods[1] (01002).aliasesEn: 1 to 3 texts"]);
    expect(validateMextNames(withEntry(1, (e) => (e.aliases = ["・"])), CONTEXT)).toEqual(["$.foods[1] (01002).aliases[0]: blank"]);
  });
});

describe("mext-2023.names.json (FOOD-13)", () => {
  it("passes the validator against the committed tables, twins and seed foods", () => {
    expect(validateMextNames(mextNames, seedNameContext())).toEqual([]);
    expect(seedNameContext().refs).toHaveLength(2538);
    expect(seedNameContext().twins.size).toBe(Object.keys(MEXT_TWINS).length);
  });

  it("gives every table food in the catalog a drafted name and an English name, not the table's text", () => {
    const byRef = new Map(mextNames.foods.map((entry) => [entry.ref, entry]));
    const rows = catalogFoodRows().filter((row) => row.origin === "table");
    expect(rows).toHaveLength(mextData.foods.length);
    for (const row of rows) {
      const entry = byRef.get(row.sourceRef!)!;
      expect([row.name, row.nameEn], row.sourceRef!).toEqual([entry.name, entry.nameEn]);
      expect(row.name, row.sourceRef!).not.toBe(row.officialName);
      // English names hold no kana or kanji (FOOD-11 stood the table's Japanese text in for them).
      expect(row.nameEn, row.sourceRef!).not.toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u);
    }
  });

  it("is stored in its canonical form (one entry per line, fixed key order)", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync("src/server/db/seed-data/mext-2023.names.json", "utf8");
    expect(text).toBe(formatMextNames(mextNames));
    expect(text.split("\n")).toHaveLength(mextNames.foods.length + 6);
  });

  it("keeps the twins' seed names", () => {
    const rows = catalogFoodRows();
    for (const [slug] of Object.entries(MEXT_TWINS)) {
      const seed = catalogFoods.find((food) => food.slug === slug)!;
      const row = rows.find((candidate) => candidate.catalogSlug === slug)!;
      expect([row.name, row.nameEn], slug).toEqual([seed.name, seed.nameEn]);
    }
  });
});
