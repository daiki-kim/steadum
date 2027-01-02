import { describe, expect, it } from "vitest";

import { catalogFoods } from "@/server/db/seed-data/foods";
import { mextData } from "@/server/db/seed-data/mext";
import { aliasTerms, officialSearchText, speciesNameApplies } from "@/server/db/seed-data/search-terms";
import { ENGLISH_COMPOUNDS, normalizeSearch, searchParts, spellSearch } from "@/shared/search";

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
 * of them. The helper reads an entry the way the search does (`termRank`): the query runs on from the
 * entry's start and covers at least its `<must>`.
 */
describe("searchParts", () => {
  const matchesInside = (text: string, query: string) => {
    const q = normalizeSearch(query);
    return searchParts(text).some((part) => part.replace(" ", "").startsWith(q) && q.length >= part.indexOf(" "));
  };

  it("writes each place as <must> <rest>, normalized, without the term's own start", () => {
    expect(searchParts("かけそば")).toEqual(["けそば ", "そば ", "ば "]);
    expect(searchParts("鶏卵(全卵・生)")).toEqual([" 卵", " 全卵", " 生"]);
    expect(searchParts("Cooked white rice")).toContain(" whiterice");
    expect(searchParts("Cooked white rice")).toContain(" rice");
  });

  it("never starts a match inside a hiragana word unless it runs to the word's end", () => {
    expect(matchesInside("ポテトチップス(うすしお)", "すし")).toBe(false);
    expect(matchesInside("ポテトチップス(うすしお)", "しお")).toBe(true);
    expect(matchesInside("ざるそば", "そば")).toBe(true);
    expect(matchesInside("ゆでたまご", "たまご")).toBe(true);
    expect(matchesInside("おいかわ(生)", "いか")).toBe(false);
  });

  it("never starts a match inside an English word unless it runs to the word's end, a plural s aside", () => {
    expect(matchesInside("Steamed rice", "tea")).toBe(false);
    expect(matchesInside("Strawberries, dried", "raw")).toBe(false);
    expect(matchesInside("Swordfish, raw", "fish")).toBe(true);
    expect(matchesInside("Soybeans, yellow", "bean")).toBe(true);
    expect(matchesInside("Soybeans, yellow", "beans")).toBe(true);
  });

  it("starts a match anywhere in a kanji or katakana word (compounds), and at each word of a name", () => {
    expect(matchesInside("鶏卵(全卵・生)", "卵")).toBe(true);
    expect(matchesInside("チキンカレーライス", "カレー")).toBe(true);
    expect(matchesInside("チキンカレーライス", "かれー")).toBe(true);
    expect(matchesInside("鶏むね肉(皮なし)", "むね肉")).toBe(true);
    expect(matchesInside("Cooked white rice", "white rice")).toBe(true);
  });

  it("makes 「の」 and 「と」 words of their own, so the word before them ends there", () => {
    expect(matchesInside("じゃがいものポタージュ", "いも")).toBe(true);
    expect(matchesInside("味噌汁(じゃがいもと玉ねぎ)", "いも")).toBe(true);
    expect(matchesInside("鶏のから揚げ", "から揚げ")).toBe(true);
  });

  it("never lets a match run over a bracket, comma or other mark", () => {
    expect(matchesInside("デーツ(なつめやし・乾)", "ツナ")).toBe(false);
    expect(matchesInside("Egg white, raw", "whiteraw")).toBe(false);
    expect(matchesInside("デーツ(なつめやし・乾)", "なつめ")).toBe(true);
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
