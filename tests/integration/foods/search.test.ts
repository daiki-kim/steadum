import { and, asc, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { foodEntries, foodSearchTerms, foods, profiles } from "@/server/db/schema";
import { nutrientSources } from "@/server/db/tables/meals";
import { catalogId, mextSlug } from "@/server/db/seed";
import { foodRoutes, listFoods } from "@/server/foods";
import { FOOD_LIST_LIMIT_MAX } from "@/shared/foods";
import { normalizeSearch, searchParts, spellSearch } from "@/shared/search";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * FOOD-12 (DESIGN-8 3.5): the catalog search over the seeded MEXT tables.
 * Normalized terms of both languages, exact > prefix > substring, own foods
 * first, the owner's recent use, shorter names, 50 rows a page.
 */

const db = getTestDb();
const routes = foodRoutes(testAuth);
const PATH = "/api/v1/foods";

const RICE = catalogId("food", "rice-cooked");
const BROWN_RICE = catalogId("food", "brown-rice-cooked");
const EGG = catalogId("food", "egg");
const BROCCOLI = catalogId("food", "broccoli");
const COLA = catalogId("food", "cola");
const TABLE_COLA = catalogId("food", mextSlug("16053"));
const DEKOPON = catalogId("food", mextSlug("07165"));
const KINAKO_GREEN = catalogId("food", mextSlug("04096"));

const CORE = { calories: 120, proteinG: 10, fatG: 5, carbG: 8 };

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

/** Ends a transaction on purpose, carrying what it read out. */
class Rollback extends Error {
  constructor(readonly value: [string[], string[]]) {
    super("rollback");
  }
}

type Item = { id: string; name: string; origin: string; common: boolean };

async function search(owner: string, q: string, extra = "") {
  const res = await call(routes.list, `${PATH}?q=${encodeURIComponent(q)}${extra}`, { owner });
  expect(res.status).toBe(200);
  return (res.json!.items as Item[]).map((item) => item.id);
}

async function createFood(owner: string, name: string) {
  const res = await call(routes.create, PATH, { method: "POST", owner, key: crypto.randomUUID(), body: { name, baseUnit: "g", ...CORE } });
  expect(res.status).toBe(201);
  return res.json as unknown as { id: string; version: number };
}

/** A lower-case token no catalog term contains, so a search by it sees only this test's foods. */
const token = () => `q${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;

async function logEntry(ownerId: string, foodId: string, localDate: string) {
  await db.insert(foodEntries).values({ ownerId, foodId, localDate, meal: "lunch", nameSnapshot: "x", unitSnapshot: "g", quantity: 100 });
}

describe("GET /api/v1/foods?q= (FOOD-12)", () => {
  it("finds the same foods for ブロッコリー, ぶろっこり and ﾌﾞﾛｯｺﾘｰ", async () => {
    const owner = await createOwner();
    const katakana = await search(owner, "ブロッコリー");
    expect(katakana).toContain(BROCCOLI);
    expect(katakana.length).toBeGreaterThan(3);
    expect(await search(owner, "ぶろっこり")).toEqual(katakana);
    expect(await search(owner, "ﾌﾞﾛｯｺﾘｰ")).toEqual(katakana);
  });

  it("finds ごはん for 「rice」 (both languages are always searched)", async () => {
    const owner = await createOwner();
    const rice = await search(owner, "rice");
    expect(rice).toContain(RICE);
    // Since FOOD-13 gave every table food an English name, 「rice」 matches well over a page of foods.
    expect(await search(owner, "brown rice")).toContain(BROWN_RICE);
    expect(await search(owner, "RICE")).toEqual(rice);
    expect(await search(owner, "ｒｉｃｅ")).toEqual(rice);
  });

  it("ranks an exact term before a prefix before a substring, over the name's length", async () => {
    const owner = await createOwner();
    const tok = token();
    // Raw lengths run the other way (substring shortest), so only the rank can give this order.
    const substring = await createFood(owner, `x${tok}`);
    const prefix = await createFood(owner, `${tok}xx`);
    const exact = await createFood(owner, `「${tok.toUpperCase()}」・・・・`);
    expect(await search(owner, tok)).toEqual([exact.id, prefix.id, substring.id]);

    // Among common foods too: the seed's コーラ is the term, the table's cola only contains it.
    const other = await createOwner();
    const cola = await search(other, "コーラ");
    expect(cola[0]).toBe(COLA);
    expect(cola).toContain(TABLE_COLA);
  });

  it("ranks a common food by its best term: an exact 別名 before a shorter name's prefix, before a substring, before one inside the table's wording", async () => {
    const owner = await createOwner();
    const tok = token();
    // Inside a transaction that is rolled back, so no other test sees these common foods.
    const ids = await db
      .transaction(async (tx) => {
        const common = async (name: string, aliases: string[] = [], aliasKind: "official_alias" | "official" = "official_alias") => {
          const values = { name, nameEn: name, kind: "ingredient" as const, baseUnit: "g" as const, ...CORE };
          const [row] = await tx
            .insert(foods)
            .values({ ownerId: null, catalogSlug: `test-${normalizeSearch(name)}`, origin: "typical", searchKey: normalizeSearch(name), ...nutrientSources(values, "typical"), ...values })
            .returning({ id: foods.id });
          await tx.insert(foodSearchTerms).values([
            { foodId: row!.id, term: name, normalized: normalizeSearch(name), spelled: spellSearch(name), ...searchParts(name), kind: "name" },
            ...aliases.map((alias) => ({
              foodId: row!.id,
              term: alias,
              normalized: normalizeSearch(alias),
              spelled: spellSearch(alias),
              ...searchParts(alias),
              kind: aliasKind,
            })),
          ]);
          return row!.id;
        };
        // Lengths run the other way (exact longest), and the exact food's own name is only a prefix match:
        // only the best (smallest) rank of its terms puts it first.
        const exact = await common(`${tok}xxxxxx`, [tok]);
        const prefix = await common(`${tok}xx`);
        const substring = await common(`y${tok}`);
        // FOOD-13: a substring inside the table's own wording only (its official name) ranks after a
        // substring of a name, though its name is shorter: 「ツナ」 inside 「こまつな　葉　生」 is no real match.
        const insideOfficial = await common(`${tok.slice(0, 3)}`, [`こまつな${tok}は`], "official");
        const found = (await listFoods(tx, owner, { q: tok })).items.map((food) => food.id);
        throw new Rollback([found, [exact, prefix, substring, insideOfficial]]);
      })
      .catch((error: unknown) => {
        if (error instanceof Rollback) return error.value;
        throw error;
      });
    expect(ids[0]).toEqual(ids[1]);
  });

  it("ranks a drafted name's prefix before a prefix of the table's 別名, over the name's length (FOOD-19)", async () => {
    const owner = await createOwner();
    const tok = token();
    const ids = await db
      .transaction(async (tx) => {
        const common = async (name: string, alias?: string) => {
          const values = { name, nameEn: name, kind: "ingredient" as const, baseUnit: "g" as const, ...CORE };
          const [row] = await tx
            .insert(foods)
            .values({ ownerId: null, catalogSlug: `test-${tok}-${normalizeSearch(name)}`, origin: "typical", searchKey: normalizeSearch(name), ...nutrientSources(values, "typical"), ...values })
            .returning({ id: foods.id });
          const term = (text: string, kind: "name" | "official_alias") => ({
            foodId: row!.id,
            term: text,
            normalized: normalizeSearch(text),
            spelled: spellSearch(text),
            ...searchParts(text),
            kind,
          });
          await tx.insert(foodSearchTerms).values([term(name, "name"), ...(alias ? [term(alias, "official_alias")] : [])]);
          return row!.id;
        };
        // The 別名's food has the shorter name, so only the rank puts the drafted name first (このしろ's つなし for ツナ).
        const byAlias = await common("zz", `${tok}x`);
        const byName = await common(`${tok}xxxxxx`);
        const found = (await listFoods(tx, owner, { q: tok })).items.map((food) => food.id);
        throw new Rollback([found, [byName, byAlias]]);
      })
      .catch((error: unknown) => {
        if (error instanceof Rollback) return error.value;
        throw error;
      });
    expect(ids[0]).toEqual(ids[1]);
  });

  it("lists own foods first, a substring of theirs before a common exact match", async () => {
    const owner = await createOwner();
    const mine = await createFood(owner, `ダイエットコーラ ${token()}`);
    const results = await search(owner, "コーラ");
    expect(results[0]).toBe(mine.id);
    expect(results[1]).toBe(COLA);
  });

  it("puts the shorter name first within one rank", async () => {
    const owner = await createOwner();
    const tok = token();
    const long = await createFood(owner, `${tok}aaaa`);
    const short = await createFood(owner, `${tok}zz`);
    expect(await search(owner, tok)).toEqual([short.id, long.id]);
  });

  it("finds a table food by the names in its 別名, never by the notes beside them", async () => {
    const owner = await createOwner();
    expect((await search(owner, "デコポン"))[0]).toBe(DEKOPON);
    expect(await search(owner, "全国糖酸度")).toEqual([]);
    expect(await search(owner, "うぐいすきな粉")).toContain(KINAKO_GREEN);
    expect(await search(owner, "うぐいす色きな粉")).toContain(KINAKO_GREEN);
  });

  it("matches nothing for a text of marks only", async () => {
    const owner = await createOwner();
    await createFood(owner, `・ー ${token()}`);
    expect(await search(owner, "・ー")).toEqual([]);
    expect(await search(owner, "（）")).toEqual([]);
  });

  it("searches an own food by its normalized name, and a rename moves it", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const tok = token();
    const food = await createFood(owner, `ブロッコリーサラダ ${tok}`);
    expect(await search(owner, `ぶろっこりさらだ${tok}`)).toEqual([food.id]);
    expect(await search(other, `ぶろっこりさらだ${tok}`)).toEqual([]);

    const res = await call(routes.update, `${PATH}/${food.id}`, {
      method: "PATCH",
      owner,
      key: crypto.randomUUID(),
      params: { id: food.id },
      body: { version: food.version, name: `カリフラワー ${tok}` },
    });
    expect(res.status).toBe(200);
    expect(await search(owner, `ぶろっこり${tok}`)).toEqual([]);
    expect(await search(owner, `かりふらわ${tok}`)).toEqual([food.id]);
  });

  it("returns 50 foods a page by default, says there are more, and refuses a larger limit", async () => {
    const owner = await createOwner();
    expect(FOOD_LIST_LIMIT_MAX).toBe(50);
    const all = await call(routes.list, PATH, { owner });
    expect(all.json!.items).toHaveLength(50);
    expect(all.json!.hasMore).toBe(true);
    expect((await call(routes.list, `${PATH}?limit=50`, { owner })).status).toBe(200);
    expect((await call(routes.list, `${PATH}?limit=51`, { owner })).status).toBe(422);
  });
});

describe("the everyday form first (FOOD-13)", () => {
  // The drafted aliases make the everyday form an exact term, so it leads the list for a new owner
  // (no own food, no recent use) in either UI language.
  for (const locale of ["ja", "en"] as const) {
    it(`${locale}: 「rice」 lists cooked white rice first`, async () => {
      const owner = await createOwner();
      await db.insert(profiles).values({ ownerId: owner, locale });
      const rice = await search(owner, "rice");
      expect(rice[0]).toBe(RICE);
    });
  }

  it("「ごはん」 lists ごはん(精白米) first, before ごはん(玄米)", async () => {
    const owner = await createOwner();
    const gohan = await search(owner, "ごはん");
    expect(gohan[0]).toBe(RICE);
    expect(gohan.indexOf(BROWN_RICE)).toBeGreaterThan(0);
    // The same for the other ways of writing it.
    expect((await search(owner, "ご飯"))[0]).toBe(RICE);
    expect((await search(owner, "白米"))[0]).toBe(RICE);
  });

  it("「卵」 lists the whole raw egg first, before the egg dishes and parts", async () => {
    const owner = await createOwner();
    const eggs = await search(owner, "卵");
    expect(eggs[0]).toBe(EGG);
    // Many egg foods match: the order, not a lone match, puts the raw egg first.
    expect(eggs.length).toBeGreaterThan(5);
    for (const q of ["たまご", "玉子", "egg"]) expect((await search(owner, q))[0], q).toBe(EGG);
  });
});

/** The names `q` lists for a new owner, in order. */
async function searchNames(owner: string, q: string) {
  const res = await call(routes.list, `${PATH}?q=${encodeURIComponent(q)}`, { owner });
  expect(res.status).toBe(200);
  return (res.json!.items as Item[]).map((item) => item.name);
}

describe("the typical food before the table's at an equal match (FOOD-13)", () => {
  // The hand-written typical foods carry an everyday serving (コップ1杯, 1本); at an equal rank they list
  // before the table's rows, and their everyday words (TYPICAL_TERMS) make them match as well as those do.
  // Before: 「牛乳」 listed 牛乳(普通牛乳) 27th, behind every dairy row headed ＜牛乳及び乳製品＞.
  it.each([
    ["牛乳", "milk"],
    ["milk", "milk"],
    ["豆乳", "soy-milk-plain"],
    ["soy milk", "soy-milk-plain"],
    ["ツナ缶", "canned-tuna-water"],
    ["ツナ", "canned-tuna-water"],
    ["緑茶", "green-tea-bottled"],
    ["ちくわ", "chikuwa"],
    ["チョコ", "milk-chocolate"],
    ["ポテトチップス", "potato-chips-salted"],
    ["缶コーヒー", "canned-coffee-low-sugar"],
    ["さば缶", "canned-mackerel-water"],
    ["カップ麺", "cup-noodles-soy"],
    ["鶏のから揚げ", "fried-chicken-karaage"],
  ])("「%s」 lists the typical %s first", async (q, slug) => {
    const owner = await createOwner();
    const found = await search(owner, q);
    expect(found[0]).toBe(catalogId("food", slug));
    // The table's rows still match: the order, not a lone match, puts the typical food first.
    expect(found.length, q).toBeGreaterThan(1);
  });

  it("「豆乳」 lists the two typical soy milks first, the table's after", async () => {
    const names = await searchNames(await createOwner(), "豆乳");
    expect(names.slice(0, 2)).toEqual(["豆乳(無調整)", "調製豆乳"]);
    expect(names).toEqual(expect.arrayContaining(["無調整豆乳", "豆乳(調製)"]));
  });
});

describe("spelled with its long-vowel mark (FOOD-13)", () => {
  // Matching drops ー (「ぶろっこり」 still finds ブロッコリー), but a term that also matches as spelled ranks first:
  // 「カレー」 is no exact or prefix match of かれい, 「ビール」 none of のびる.
  it("「カレー」 lists the curries, then かれい", async () => {
    const names = await searchNames(await createOwner(), "カレー");
    const curries = names.filter((name) => name.includes("カレー"));
    // Every curry before every flatfish (干しかれい, まがれい, …): none matches as spelled.
    expect(names.slice(0, curries.length), names.join(",")).toEqual(curries);
    expect(names.some((name) => /[かが]れい/u.test(name)), names.join(",")).toBe(true);
  });

  it("「ビール」 lists the beers, then のびる", async () => {
    const names = await searchNames(await createOwner(), "ビール");
    expect(names[0]).toBe("ビール(淡色)");
    expect(names.indexOf("のびる(生)")).toBeGreaterThan(names.filter((name) => name.includes("ビール")).length - 1);
  });

  it("still finds ブロッコリー without the mark", async () => {
    const names = await searchNames(await createOwner(), "ぶろっこり");
    expect(names[0]).toBe("ブロッコリー(生)");
  });
});

describe("fish names (FOOD-13)", () => {
  it("「サーモン」 lists the Atlantic salmon series under one name", async () => {
    const names = await searchNames(await createOwner(), "サーモン");
    expect(names[0]).toMatch(/^アトランティックサーモン\(/u);
    expect(names.filter((name) => name.startsWith("たいせいようさけ"))).toEqual([]);
  });

  it("「さけ」 lists the chum salmon first, not its roe: 「さけ（標準和名）」 names the fish", async () => {
    const names = await searchNames(await createOwner(), "さけ");
    expect(names[0]).toBe("しろさけ(生)");
    const lastSalmon = names.findLastIndex((name) => name.startsWith("しろさけ("));
    for (const roe of ["イクラ", "すじこ"]) expect(names.indexOf(roe), roe).toBeGreaterThan(lastSalmon);
  });

  it("「ツナ」 lists 小松菜 (こまつな) after every ツナ food: a substring inside the table's wording ranks last", async () => {
    const names = await searchNames(await createOwner(), "ツナ");
    const komatsuna = names.findIndex((name) => name.startsWith("小松菜"));
    expect(komatsuna).toBeGreaterThan(names.findLastIndex((name) => name.includes("ツナ")));
  });
});

describe("words, not letters (FOOD-19)", () => {
  // A substring match starts where a word of the name starts, or inside a word only as its last part
  // (かけ|そば, sword|fish); the table's own wording matches by its start after the drafted names do.
  it("「ツナ」 lists no このしろ in the top 3: its 別名 つなし starts with つな, but that is the table's wording", async () => {
    const names = await searchNames(await createOwner(), "ツナ");
    expect(names.slice(0, 3).every((name) => name.includes("ツナ")), names.join(",")).toBe(true);
    const konoshiro = names.indexOf("このしろ(生)");
    // Still found, after every food that has ツナ at the start of one of its names.
    expect(konoshiro, names.join(",")).toBeGreaterThan(names.findLastIndex((name) => name.startsWith("ツナ")));
  });

  it("「ツナ」 does not match デーツ(なつめやし): the letters straddle a bracket", async () => {
    const names = await searchNames(await createOwner(), "ツナ");
    expect(names.filter((name) => name.startsWith("デーツ"))).toEqual([]);
  });

  it("「ツナ」 still finds a food through any substring of the table's wording or a reading, after every drafted-name match", async () => {
    // DESIGN.md: official names, 別名 and readings keep plain substring matching, ranked last (7):
    // ナタデココ by its official 「ココナッツ　ナタデココ」, 小松菜 by こまつな.
    const names = await searchNames(await createOwner(), "ツナ");
    const lastDrafted = names.findLastIndex((name) => name.includes("ツナ"));
    for (const name of ["ナタデココ", "小松菜(生)"]) {
      expect(names.indexOf(name), name).toBeGreaterThan(lastDrafted);
    }
  });

  it("「egg」 does not match なす (eggplant), and 「eggp」 still does", async () => {
    const owner = await createOwner();
    const names = await searchNames(owner, "egg");
    expect(names[0]).toBe("鶏卵(全卵・生)");
    expect(names.filter((name) => name.includes("なす")), names.join(",")).toEqual([]);
    expect(await searchNames(owner, "eggp")).toContain("なす(生)");
  });

  it("keeps an English term that has the word outside the compound too (「Egg and eggplant」 for 「egg」)", async () => {
    const owner = await createOwner();
    const tok = token();
    const ids = await db
      .transaction(async (tx) => {
        const common = async (nameEn: string) => {
          const name = `${tok}-${normalizeSearch(nameEn)}`;
          const values = { name, nameEn, kind: "ingredient" as const, baseUnit: "g" as const, ...CORE };
          const [row] = await tx
            .insert(foods)
            .values({ ownerId: null, catalogSlug: `test-${name}`, origin: "typical", searchKey: normalizeSearch(name), ...nutrientSources(values, "typical"), ...values })
            .returning({ id: foods.id });
          await tx.insert(foodSearchTerms).values({ foodId: row!.id, term: nameEn, normalized: normalizeSearch(nameEn), spelled: spellSearch(nameEn), ...searchParts(nameEn), kind: "en" });
          return row!.id;
        };
        const both = await common(`Egg and eggplant ${tok}`);
        const compoundOnly = await common(`Eggplant ${tok}`);
        const found = (await listFoods(tx, owner, { q: "egg", limit: FOOD_LIST_LIMIT_MAX })).items.map((food) => food.id);
        throw new Rollback([found.filter((id) => id === both || id === compoundOnly), [both]]);
      })
      .catch((error: unknown) => {
        if (error instanceof Rollback) return error.value;
        throw error;
      });
    expect(ids[0]).toEqual(ids[1]);
  });

  it.each([
    ["むね肉 皮なし", "鶏むね肉(皮なし・生)"],
    ["全卵 生", "鶏卵(全卵・生)"],
    ["チキン プレーン", "サラダチキン(プレーン)"],
    ["チップス うすしお", "ポテトチップス(うすしお)"],
  ])("「%s」 finds %s: a match runs on over the bracket part of the name", async (q, name) => {
    expect(await searchNames(await createOwner(), q)).toContain(name);
  });

  it.each([
    ["thigh", "スイートチョコレート(カカオ増量)"],
    ["ラー油", "にら(油いため)"],
  ])("「%s」 does not list %s: an English or hiragana word's ending does not run on over a bracket or comma", async (q, name) => {
    const names = await searchNames(await createOwner(), q);
    expect(names.length).toBeGreaterThan(0);
    expect(names, names.join(",")).not.toContain(name);
  });

  it("「ham」 does not list ハンバーグ (hamburg steak), and 「hamburg」 still does", async () => {
    const owner = await createOwner();
    const names = await searchNames(owner, "ham");
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => name.startsWith("ハンバーグ")), names.join(",")).toEqual([]);
    expect(await searchNames(owner, "hamburg")).toContain("ハンバーグ(合いびき)");
  });

  it("「tea」 does not match steamed foods: the letters sit inside a word", async () => {
    const names = await searchNames(await createOwner(), "tea");
    expect(names).not.toContain("肉まん");
    expect(names.length).toBeGreaterThan(0);
  });

  it("「すし」 does not match ポテトチップス(うすしお), while 「しお」 (the word's last part) does", async () => {
    const owner = await createOwner();
    expect(await searchNames(owner, "すし")).not.toContain("ポテトチップス(うすしお)");
    expect(await searchNames(owner, "しお")).toContain("ポテトチップス(うすしお)");
  });

  it.each([
    ["そば", "ざるそば"],
    ["うどん", "きつねうどん"],
    ["カレー", "チキンカレーライス"],
    ["かれー", "チキンカレーライス"],
    ["いも", "じゃがいものポタージュ"],
    ["fish", "めかじき(生)"],
    ["bean", "納豆"],
  ])("「%s」 still finds %s (the end of a word, or inside a katakana compound)", async (q, name) => {
    expect(await searchNames(await createOwner(), q)).toContain(name);
  });
});

describe("accents and hiragana word endings (FOOD-20)", () => {
  it.each([
    ["sablé", "サブレ", "ぎんだら"],
    ["rosé", "ワイン(ロゼ)", "糖"],
  ])("「%s」 finds %s and no food through an English compound (sablefish, sucrose, dextrose)", async (q, name, other) => {
    const names = await searchNames(await createOwner(), q);
    expect(names).toContain(name);
    expect(names.filter((found) => found.includes(other) || found.startsWith("ラムネ")), names.join(",")).toEqual([]);
  });

  it.each([
    ["consomme", "野菜のコンソメスープ"],
    ["consommé", "野菜のコンソメスープ"],
    ["glace", "にんじん(グラッセ)"],
    ["glacé", "マロングラッセ"],
  ])("「%s」 finds %s: a query with or without the accent finds the accented English name", async (q, name) => {
    expect(await searchNames(await createOwner(), q)).toContain(name);
  });

  it("「ac」 does not list the glacé foods: the é is a letter of the word, not its end", async () => {
    const names = await searchNames(await createOwner(), "ac");
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => name.includes("グラッセ")), names.join(",")).toEqual([]);
  });

  // FOOD-19 review: queries that start inside a hiragana word and run into its bracket, still found through an
  // alias or the table's wording.
  it.each([
    ["さばふらい", "まさば(フライ)"],
    ["とうびし 生", "ひし(とうびし・生)"],
  ])("「%s」 finds %s", async (q, name) => {
    expect(await searchNames(await createOwner(), q)).toContain(name);
  });

  // FOOD-20 review: a hiragana word's ending never crosses into its bracket, because the ending is often another
  // food's whole name; the query names one food and must not list only a different one.
  it.each([
    ["まだい 生", "あまだい(生)"],
    ["まだい 水煮", "あまだい(水煮)"],
    ["うなぎ 生", "やつめうなぎ(生)"],
    ["ぶどう 生", "うみぶどう(生)"],
    ["しまあじ 生", "にしまあじ(生)"],
    ["かさご 生", "たかさご(生)"],
    ["まさば 生", "ごまさば(生)"],
    ["まさば 水煮", "ごまさば(水煮)"],
    ["まさば 焼き", "ごまさば(焼き)"],
    ["まつたけ 生", "やなぎまつたけ(生)"],
  ])("「%s」 does not list %s", async (q, name) => {
    const names = await searchNames(await createOwner(), q);
    expect(names, names.join(",")).not.toContain(name);
  });

  it("「かさご 生」 still finds かさご(生), from its word's start", async () => {
    expect(await searchNames(await createOwner(), "かさご 生")).toContain("かさご(生)");
  });
});

describe("recent use in the list (FOOD-12)", () => {
  // 05:00 UTC on 2026-06-11 is still 2026-06-10 in the owner's zone (America/Los_Angeles), while it is
  // already 2026-06-11 in UTC and on a host in Asia/Tokyo: a window from either of those dates starts a day late.
  const NOW = new Date("2026-06-11T05:00:00Z");
  const TODAY = "2026-06-10";
  const FIRST_DAY = "2026-03-13"; // 2026-06-10 and the 89 days before it
  const DAY_BEFORE = "2026-03-12";
  const ownerInLosAngeles = async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "America/Los_Angeles" });
    return owner;
  };

  it("lifts the foods the owner logged in their last 90 days", async () => {
    const owner = await ownerInLosAngeles();
    const other = await createOwner();
    // 「ごは」 is a prefix of both names (and of no exact term), so only recent use and length order them;
    // 「ごはん」 itself is an exact alias of ごはん(精白米) since FOOD-13.
    const ids = async () =>
      (await listFoods(db, owner, { q: "ごは" }, NOW)).items.map((food) => food.id).filter((id) => id === RICE || id === BROWN_RICE);
    // Unused, the shorter name comes first: ごはん(玄米) before ごはん(精白米).
    expect(await ids()).toEqual([BROWN_RICE, RICE]);

    // The day before the window, however often, and another owner's use do not count.
    for (let i = 0; i < 3; i += 1) await logEntry(owner, BROWN_RICE, DAY_BEFORE);
    await logEntry(owner, RICE, FIRST_DAY);
    for (let i = 0; i < 5; i += 1) await logEntry(other, BROWN_RICE, TODAY);
    expect(await ids()).toEqual([RICE, BROWN_RICE]);

    // More uses in the window win.
    await logEntry(owner, BROWN_RICE, TODAY);
    await logEntry(owner, BROWN_RICE, "2026-06-01");
    expect(await ids()).toEqual([BROWN_RICE, RICE]);
  });

  it("lifts recent foods with no search text too, after own foods", async () => {
    const owner = await ownerInLosAngeles();
    const own = await createFood(owner, `自作 ${token()}`);
    await logEntry(owner, DEKOPON, TODAY);
    const items = (await listFoods(db, owner, {}, NOW)).items.map((food) => food.id);
    expect(items.slice(0, 2)).toEqual([own.id, DEKOPON]);
  });

  it("with no search text, lists the everyday (typical) foods before the table's, each by name", async () => {
    const owner = await ownerInLosAngeles();
    const items = (await listFoods(db, owner, {}, NOW)).items;
    const origins = items.map((food) => food.origin);
    expect(origins[0]).toBe("typical");
    const lastTypical = origins.lastIndexOf("typical");
    expect(origins.slice(0, lastTypical + 1).every((origin) => origin === "typical")).toBe(true);
    const byName = await db
      .select({ id: foods.id })
      .from(foods)
      .where(and(isNull(foods.ownerId), isNull(foods.archivedAt), eq(foods.origin, "typical")))
      .orderBy(asc(foods.name), asc(foods.id))
      .limit(lastTypical + 1);
    expect(items.slice(0, lastTypical + 1).map((food) => food.id)).toEqual(byName.map((row) => row.id));
  });

  it("does not lift a food only another owner logged", async () => {
    const owner = await ownerInLosAngeles();
    const other = await createOwner();
    await logEntry(other, DEKOPON, TODAY);
    const items = (await listFoods(db, owner, {}, NOW)).items.map((food) => food.id);
    expect(items).not.toContain(DEKOPON);
  });
});

describe("search speed (FOOD-12, DESIGN-8 11)", () => {
  it("answers in under 50 ms at the 95th percentile over the seeded catalog", async () => {
    const owner = await createOwner();
    const common = await db.select({ id: foods.id }).from(foods).where(and(isNull(foods.ownerId), isNull(foods.archivedAt)));
    expect(common.length).toBeGreaterThan(2500);
    // An owner with history: 200 entries over 60 foods, and a few own foods.
    for (let i = 0; i < 200; i += 1) await logEntry(owner, common[(i * 37) % 60]!.id, "2026-06-01");
    for (let i = 0; i < 5; i += 1) await createFood(owner, `自作ごはん ${i}`);
    const queries = ["", "ご", "ごはん", "ブロッコリー", "rice", "卵", "た", "a", "牛乳", "こめ", "しょうゆ", "チーズ", "さけ", "とり", "豆腐", "みそ", "パン", "zzzz", "コーラ", "ぶた"];
    const NOW = new Date("2026-06-10T03:00:00Z");
    for (const q of queries.slice(0, 5)) await listFoods(db, owner, { q }, NOW); // warm up
    const times: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      for (const q of queries) {
        const start = performance.now();
        await listFoods(db, owner, { q }, NOW);
        times.push(performance.now() - start);
      }
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
    console.info(`food search p95 ${p95.toFixed(1)} ms over ${times.length} queries`);
    expect(p95).toBeLessThan(50);
  });
});
