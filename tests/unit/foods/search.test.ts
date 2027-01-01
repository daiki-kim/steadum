import { describe, expect, it } from "vitest";

import { catalogFoods } from "@/server/db/seed-data/foods";
import { mextData } from "@/server/db/seed-data/mext";
import { aliasTerms } from "@/server/db/seed-data/search-terms";
import { normalizeSearch } from "@/shared/search";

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
