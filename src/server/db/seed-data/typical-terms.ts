/**
 * Everyday search words of the hand-written typical foods (FOOD-13), the seed's counterpart of the drafted
 * aliases in mext-2023.names.json. With them a typical food matches the short word people type
 * (「牛乳」, 「ちくわ」, 「milk」) as well as the table's rows do, and at an equal rank the typical food,
 * with its everyday serving, lists first (`listFoods`). Keyed by slug; a slug not here has its names only.
 */
export const TYPICAL_TERMS: Readonly<Record<string, { aliases?: readonly string[]; aliasesEn?: readonly string[] }>> = {
  milk: { aliases: ["牛乳", "ぎゅうにゅう", "ミルク"], aliasesEn: ["milk"] },
  "soy-milk-plain": { aliases: ["豆乳", "無調整豆乳"], aliasesEn: ["soy milk", "soymilk"] },
  "soy-milk-adjusted": { aliases: ["豆乳(調製)"], aliasesEn: ["soy milk, sweetened"] },
  "salad-chicken-plain": { aliases: ["サラダチキン"], aliasesEn: ["chicken breast"] },
  "onigiri-salmon": { aliases: ["おにぎり", "鮭おにぎり"], aliasesEn: ["rice ball", "onigiri"] },
  "onigiri-tuna-mayo": { aliases: ["ツナマヨおにぎり"] },
  "fried-chicken-karaage": { aliases: ["鶏のから揚げ", "から揚げ", "唐揚げ", "からあげ"], aliasesEn: ["karaage", "fried chicken"] },
  "frozen-gyoza": { aliases: ["餃子", "ぎょうざ"], aliasesEn: ["gyoza", "dumplings"] },
  "cup-noodles-soy": { aliases: ["カップ麺", "カップラーメン"], aliasesEn: ["cup noodles"] },
  "canned-tuna-water": { aliases: ["ツナ缶", "ツナ"], aliasesEn: ["canned tuna", "tuna"] },
  "canned-mackerel-water": { aliases: ["さば缶", "サバ缶"], aliasesEn: ["canned mackerel"] },
  chikuwa: { aliases: ["ちくわ", "竹輪"], aliasesEn: ["chikuwa"] },
  "greek-yogurt-plain": { aliases: ["ギリシャヨーグルト"], aliasesEn: ["greek yogurt"] },
  "potato-chips-salted": { aliases: ["ポテトチップス", "ポテチ"], aliasesEn: ["potato chips", "chips"] },
  "milk-chocolate": { aliases: ["チョコ", "チョコレート", "板チョコ"], aliasesEn: ["chocolate"] },
  "whey-protein-plain": { aliases: ["プロテイン"], aliasesEn: ["whey protein", "protein powder"] },
  "protein-bar-chocolate": { aliases: ["プロテインバー"], aliasesEn: ["protein bar"] },
  "energy-jelly-drink": { aliases: ["ゼリー飲料"], aliasesEn: ["jelly drink"] },
  "canned-coffee-low-sugar": { aliases: ["缶コーヒー"], aliasesEn: ["canned coffee"] },
  "orange-juice": { aliases: ["オレンジジュース"], aliasesEn: ["orange juice"] },
  "green-tea-bottled": { aliases: ["緑茶", "お茶"], aliasesEn: ["green tea"] },
};
