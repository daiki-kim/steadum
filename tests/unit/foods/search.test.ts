import { describe, expect, it } from "vitest";

import { catalogFoods } from "@/server/db/seed-data/foods";
import { mextData } from "@/server/db/seed-data/mext";
import { aliasTerms, officialSearchText, speciesNameApplies } from "@/server/db/seed-data/search-terms";
import { ENGLISH_COMPOUNDS, normalizeSearch, searchParts, searchPartsPatterns, spellSearch } from "@/shared/search";

/** FOOD-12 (DESIGN-8 3.5): one normalization for the stored terms, own foods' keys and the query. */
describe("normalizeSearch", () => {
  it("makes katakana, hiragana and half-width katakana spellings equal", () => {
    expect(normalizeSearch("ブロッコリー")).toBe("ぶろっこり");
    expect(normalizeSearch("ぶろっこり")).toBe("ぶろっこり");
    expect(normalizeSearch("ﾌﾞﾛｯｺﾘｰ")).toBe("ぶろっこり");
  });

  it("folds width and case, and compatibility characters (NFKC)", () => {
    expect(normalizeSearch("ＲＩＣＥ")).toBe("rice");
    expect(normalizeSearch("Cooked White Rice")).toBe("cookedwhiterice");
    expect(normalizeSearch("㎏")).toBe("kg");
    expect(normalizeSearch("２００ｇ")).toBe("200g");
  });

  it("drops long-vowel marks, middle dots, brackets, spaces and punctuation", () => {
    expect(normalizeSearch("こめ　［水稲めし］　精白米")).toBe("こめ水稲めし精白米");
    expect(normalizeSearch("ごはん(精白米)")).toBe("ごはん精白米");
    expect(normalizeSearch("＜魚類＞　（さけ・ます類）　しろさけ")).toBe("魚類さけます類しろさけ");
    expect(normalizeSearch("チーズ・ケーキ")).toBe("ちずけき");
    expect(normalizeSearch("100%ジュース")).toBe("100じゅす");
    expect(normalizeSearch("a_b c\\d")).toBe("abcd");
    expect(normalizeSearch("コーヒー〜")).toBe("こひ");
  });

  it("keeps kanji, digits and voiced kana, and leaves nothing of a string of marks", () => {
    expect(normalizeSearch("鮭おにぎり")).toBe("鮭おにぎり");
    expect(normalizeSearch("ｶﾞﾑ")).toBe("がむ");
    expect(normalizeSearch("ヴ")).toBe("ゔ");
    expect(normalizeSearch("ー・（）　")).toBe("");
    expect(normalizeSearch("")).toBe("");
  });

  it("drops the accents of Latin letters, so 「consomme」 is 「consommé」 (FOOD-20)", () => {
    expect(normalizeSearch("Vegetable consommé soup")).toBe("vegetableconsommesoup");
    expect(normalizeSearch("Marrons glacés")).toBe("marronsglaces");
    expect(normalizeSearch("CRÈME BRÛLÉE")).toBe("cremebrulee");
    expect(normalizeSearch("Jalapeño, açaí")).toBe("jalapenoacai");
    // A decomposed é (e, then the combining acute accent) folds the same as the composed one.
    expect(normalizeSearch(`consomme${String.fromCharCode(0x301)}`)).toBe("consomme");
  });

  it("keeps kana voicing marks: only Latin letters lose their accents (が is not か, ぱ not は)", () => {
    expect(normalizeSearch("がっこう")).toBe("がっこう");
    expect(normalizeSearch("パン")).toBe("ぱん");
    expect(normalizeSearch("ガ")).not.toBe(normalizeSearch("カ"));
    expect(normalizeSearch("ﾊﾟﾝ")).toBe("ぱん");
  });

  it("is idempotent over every name and alias of the catalog", () => {
    const texts = [
      ...catalogFoods.flatMap((food) => [food.name, food.nameEn]),
      ...mextData.foods.flatMap((food) => [food.officialName, ...food.aliases]),
    ];
    for (const text of texts) {
      const once = normalizeSearch(text);
      expect(normalizeSearch(once)).toBe(once);
      // No katakana, upper case or space survives.
      expect(once, text).not.toMatch(/[ァ-ヶA-Z\s]/u);
    }
  });
});

/** FOOD-13: the spelled form ranks a term that matches with its long-vowel marks before one that matches only without. */
describe("spellSearch", () => {
  it("keeps the long-vowel mark, so カレー and かれい, ビール and びる differ", () => {
    expect(spellSearch("カレー")).toBe("かれー");
    expect(spellSearch("かれい")).toBe("かれい");
    expect(spellSearch("ビール")).not.toBe(spellSearch("ビル"));
    // Matching is unchanged: both forms meet once the marks are gone.
    expect(normalizeSearch("カレー")).toBe(normalizeSearch("かれ"));
  });

  it("writes every long-vowel and wave-dash variant, and a run of them, as one ー", () => {
    for (const text of ["コーヒー", "ｺｰﾋｰ", "コ〜ヒ〜", "コ～ヒ～", "コ~ヒ~", "コーーヒー"]) expect(spellSearch(text), text).toBe("こーひー");
  });

  it("drops the accents of Latin letters like normalizeSearch (FOOD-20)", () => {
    expect(spellSearch("Consommé")).toBe("consomme");
    expect(spellSearch("ガーリック")).toBe("がーりっく");
  });

  it("folds and drops like normalizeSearch otherwise, and is idempotent", () => {
    expect(spellSearch("ブロッコリー（生）")).toBe("ぶろっこりー生");
    expect(spellSearch("Cooked White Rice")).toBe("cookedwhiterice");
    expect(spellSearch("・ー・")).toBe("ー");
    for (const food of catalogFoods) expect(spellSearch(spellSearch(food.name))).toBe(spellSearch(food.name));
  });
});

/** FOOD-13: the table's group headers name the group, not the food. */
describe("officialSearchText", () => {
  it.each([
    ["＜牛乳及び乳製品＞　（液状乳類）　生乳　ジャージー種", "生乳 ジャージー種"],
    ["＜魚類＞　（さけ・ます類）　しろさけ　生", "しろさけ 生"],
    ["だいず　［その他］　豆乳　豆乳", "だいず 豆乳 豆乳"],
    ["こめ　［水稲めし］　精白米　うるち米", "こめ 精白米 うるち米"],
    // A bracket that is no group header stays: 「（添付調味料等を含むもの）」.
    ["こむぎ　［即席めん類］　即席中華めん　油揚げ　乾　（添付調味料等を含むもの）", "こむぎ 即席中華めん 油揚げ 乾 （添付調味料等を含むもの）"],
  ])("%s → %s", (officialName, text) => {
    expect(officialSearchText(officialName)).toBe(text);
  });

  it("leaves no dairy row starting with 牛乳及び乳製品", () => {
    for (const food of mextData.foods) expect(normalizeSearch(officialSearchText(food.officialName)), food.ref).not.toMatch(/^牛乳及び乳製品/u);
  });
});

/** FOOD-13: 「さけ（標準和名）」 names the fish: a term of the fish, not of its roe. */
describe("speciesNameApplies", () => {
  const SALMON = "＜魚類＞　（さけ・ます類）　しろさけ　";
  it.each([
    ["さけ（標準和名）", `${SALMON}生`, "しろさけ(生)", true],
    ["さけ（標準和名）", `${SALMON}イクラ`, "イクラ", false],
    ["さけ（標準和名）", `${SALMON}すじこ`, "すじこ", false],
    ["まくさ（和名）", "てんぐさ　ところてん", "ところてん", false],
    ["まくさ（和名）", "てんぐさ　素干し", "てんぐさ(素干し)", true],
    // Not a species note: always a term.
    ["あきさけ", `${SALMON}イクラ`, "イクラ", true],
  ])("%s on %s (%s): %s", (alias, officialName, name, applies) => {
    expect(speciesNameApplies(alias, officialName, name)).toBe(applies);
  });
});

/** FOOD-12: 別名 from the table's 備考 become search terms; notes that are not names are dropped. */
describe("aliasTerms", () => {
  it.each([
    ["オート", ["オート"]],
    ["デコポン（全国糖酸度統一基準を満たすもの）", ["デコポン"]],
    ["うぐいす色きな粉あるいはうぐいすきな粉", ["うぐいす色きな粉", "うぐいすきな粉"]],
    ["かんしょ（甘藷）", ["かんしょ", "甘藷"]],
    ["香菜（シャンツァイ）", ["香菜", "シャンツァイ"]],
    ["さけ（標準和名）", ["さけ"]],
    ["くびれずた（和名）", ["くびれずた"]],
    ["いんげんまめ（関西）", ["いんげんまめ"]],
    ["こはだ（小型魚）", ["こはだ"]],
    // A bracket followed by more of the name reads one word of it: not a name of the food.
    ["赤貝（さるぼう）味付け缶詰", ["赤貝味付け缶詰"]],
    ["かんしょ（甘藷）でん粉", ["かんしょでん粉"]],
    ["ばれいしょ（馬鈴薯）でん粉", ["ばれいしょでん粉"]],
    ["たい焼を含む", ["たい焼"]],
    ["いわし等の場合はいしる又はよしる等", ["いしる", "よしる"]],
  ])("%s → %j", (alias, terms) => {
    expect(aliasTerms(alias)).toEqual(terms);
  });

  it("turns every alias of the table into at least one name, and no term is a note", () => {
    const aliases = mextData.foods.flatMap((food) => food.aliases);
    expect(aliases.length).toBeGreaterThan(1000);
    for (const alias of aliases) {
      const terms = aliasTerms(alias);
      expect(terms.length, alias).toBeGreaterThan(0);
      for (const term of terms) {
        expect(term, alias).not.toMatch(/[（）()]|あるいは|又は|または|を含む|もの$|基準|和名|の場合|^等|等$/);
        expect(normalizeSearch(term), alias).not.toBe("");
      }
    }
  });
});

/**
 * FOOD-19: where a substring match may start, so a query matches words and not letters that straddle two
 * of them. These pin the stored form; the integration tests (tests/integration/foods/search.test.ts) prove
 * the matching against the seeded catalog.
 */
describe("searchParts", () => {
  it("writes each word as ^<word to the term's end>, |<word>/<rest of its part> and |<word>#<to a later word's end>#, and each kanji or katakana word once more in inner", () => {
    expect(searchParts("鶏卵(全卵・生)")).toEqual({
      parts: "^鶏卵全卵生|鶏卵/|鶏卵#全卵#|鶏卵#全卵生#^全卵生|全卵/|全卵#生#^生|生/",
      inner: "|鶏卵|全卵|生",
    });
    expect(searchParts("チキンカレーライス")).toEqual({ parts: "^ちきんかれらいす|ちきんかれらいす/", inner: "|ちきんかれらいす" });
  });

  it("keeps a hiragana word whole, so a match inside it must reach its end: no すし in うすしお", () => {
    expect(searchParts("ポテトチップス(うすしお)")).toEqual({
      parts: "^ぽてとちっぷすうすしお|ぽてとちっぷす/|ぽてとちっぷす#うすしお#^うすしお|うすしお/",
      inner: "|ぽてとちっぷす",
    });
  });

  it("lets a match from inside a kanji or katakana word cross a bracket only to a later word's end, so no 「ツナ」 runs from デーツ into なつめやし", () => {
    expect(searchParts("デーツ(なつめやし・乾)")).toEqual({
      parts: "^でつなつめやし乾|でつ/|でつ#なつめやし#|でつ#なつめやし乾#^なつめやし乾|なつめやし/|なつめやし*乾*^乾|乾/",
      inner: "|でつ|乾",
    });
  });

  it("runs an English word's rest on over spaces, and moves a plural s into the rest", () => {
    expect(searchParts("Cooked white rice")).toEqual({ parts: "^cookedwhiterice|cooked/whiterice^whiterice|white/rice^rice|rice/", inner: "" });
    expect(searchParts("Soybeans, yellow")).toEqual({ parts: "^soybeansyellow|soybean/s^yellow|yellow/", inner: "" });
  });

  it("makes 「の」 a word of its own, so the word before it ends there", () => {
    expect(searchParts("じゃがいものポタージュ").parts).toBe("^じゃがいものぽたじゅ|じゃがいも/のぽたじゅ^のぽたじゅ|の/ぽたじゅ^ぽたじゅ|ぽたじゅ/");
    // Inside a word too (no dictionary tells the particle apart): こ|の|しろ, so 「のしろ」 starts a word there.
    expect(searchParts("このしろ").parts).toBe("^このしろ|こ/のしろ^のしろ|の/しろ^しろ|しろ/");
  });
});

describe("searchPartsPatterns", () => {
  it("looks for a word start, every split past a word's end (within its part, or across to a later word's end), and kana or kanji inside a word", () => {
    expect(searchPartsPatterns("すし")).toEqual({ parts: ["^すし", "す/し", "すし/", "す#し#"], inner: "すし" });
    // English is never inside a kanji or katakana word.
    expect(searchPartsPatterns("a")).toEqual({ parts: ["^a", "a/"], inner: null });
    // Past a hiragana word's end into a later part only with HIRAGANA_CROSS_MIN letters before the cut (FOOD-20).
    expect(searchPartsPatterns("あわび生").parts).toEqual(["^あわび生", "あ/わび生", "あわ/び生", "あわび/生", "あわび生/", "あ#わび生#", "あわ#び生#", "あわび#生#", "あわび*生*"]);
    expect(searchPartsPatterns("くろあわび").parts.filter((pattern) => pattern.includes("*"))).toEqual(["くろあ*わび*", "くろあわ*び*"]);
    // Only a hiragana head: no English, kanji or katakana one, and none shorter than three letters.
    expect(searchPartsPatterns("cheese").parts.filter((pattern) => pattern.includes("*"))).toEqual([]);
    expect(searchPartsPatterns("赤身まぐろ").parts.filter((pattern) => pattern.includes("*"))).toEqual([]);
    expect(searchPartsPatterns("みか缶").parts.filter((pattern) => pattern.includes("*"))).toEqual([]);
  });
});

/** The SQL match (`partsMatch`) in plain strings: one `strpos` per pattern. */
function partsMatch(term: string, query: string): boolean {
  const { parts, inner } = searchParts(term);
  const patterns = searchPartsPatterns(normalizeSearch(query));
  return patterns.parts.some((pattern) => parts.includes(pattern)) || (patterns.inner !== null && inner.includes(patterns.inner));
}

describe("searchParts with searchPartsPatterns", () => {
  it.each([
    ["鶏むね肉(皮なし・生)", "むね肉 皮なし"],
    ["鶏卵(全卵・生)", "全卵 生"],
    ["鶏卵(全卵・生)", "卵 生"],
    ["サラダチキン(プレーン)", "チキン プレーン"],
    ["ポテトチップス(うすしお)", "チップス うすしお"],
    ["ライム(果汁・生)", "ム果汁"],
    ["Spinach, summer harvest, raw", "harvest raw"],
    // Accented Latin words (FOOD-20): the accent is no word break, and a query with or without it finds the word.
    ["Vegetable consommé soup", "consomme"],
    ["Vegetable consommé soup", "consommé"],
    ["Vegetable consommé soup", "consommé soup"],
    ["Carrot, glacé", "glacé"],
    ["Carrot, glacé", "glace"],
    ["Marrons glacés (candied chestnuts)", "glacé"],
    // A hiragana word's ending of three letters or more crosses to a later word's end like a kanji one (FOOD-20).
    ["あわび(くろあわび・生)", "あわび 生"],
    ["なつみかん(缶詰)", "みかん缶詰"],
    ["めばちまぐろ(赤身・生)", "まぐろ赤身"],
  ])("finds %s for 「%s」: from a word's start over the bracket, or from inside a kanji or katakana word to a later word's end", (term, query) => {
    expect(partsMatch(term, query)).toBe(true);
  });

  it.each([
    ["デーツ(なつめやし・乾)", "ツナ"],
    ["ポテトチップス(うすしお)", "すし"],
    ["ポテトチップス(うすしお)", "チップス うす"],
    ["Steamed bun", "tea"],
    // A hiragana or English word's ending, then a later word: no crossing (FOOD-19 review).
    ["にら(油いため)", "ラー油"],
    ["Spinach, summer harvest, raw", "straw"],
    ["Chicken skin, breast, raw", "straw"],
    ["Dark chocolate, sweet, high cacao", "thigh"],
    ["Chum salmon, mefun (salted kidney)", "unsalted"],
    ["goat's milk", "oats"],
    ["Canned tuna, in water, light meat", "ain"],
    ["Soybeans, yellow", "bean yellow"],
    // A word of one hiragana letter (cut off by と, or after a kanji) does not start a crossing match.
    ["ししとう(油いため)", "う油"],
    ["松前漬け(しょうゆ漬)", "けし"],
    // Letters inside an accented Latin word that do not reach its end (FOOD-20): the é is a letter of the word.
    // A hiragana word's ending shorter than three letters still does not cross (FOOD-20).
    ["あわび(くろあわび・生)", "わび 生"],
    ["めばちまぐろ(赤身・生)", "ろ赤身"],
    // Nor does a three-letter hiragana ending run on over a later word's start only.
    ["なつみかん(缶詰)", "みかん缶"],
    ["Carrot, glacé", "ac"],
    ["Marrons glacés (candied chestnuts)", "ac"],
    ["Vegetable consommé soup", "omm"],
    ["Vegetable consommé soup", "onsomm soup"],
  ])("does not find %s for 「%s」: only a kanji or katakana word's ending, or a word's start longer than one letter, runs on past its part", (term, query) => {
    expect(partsMatch(term, query)).toBe(false);
  });
});

describe("ENGLISH_COMPOUNDS", () => {
  it("lists each compound under a word it starts or ends with, all in normalizeSearch form", () => {
    for (const [word, compounds] of Object.entries(ENGLISH_COMPOUNDS)) {
      expect(normalizeSearch(word), word).toBe(word);
      for (const compound of compounds) {
        expect(normalizeSearch(compound), compound).toBe(compound);
        expect(compound.startsWith(word) || compound.endsWith(word), `${word} in ${compound}`).toBe(true);
      }
    }
    expect(ENGLISH_COMPOUNDS.egg).toContain("eggplant");
  });
});
