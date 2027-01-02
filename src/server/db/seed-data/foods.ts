import type { BaseUnit, FoodKind, ServingKind } from "../tables/enums";

export type CatalogServing = {
  kind: ServingKind;
  label: string;
  labelEn: string;
  /** In the food's base unit (g or ml). */
  quantity: number;
};

/** Per 100 g / 100 ml. `null` = no data (shown as "No data", never treated as 0). */
export type CatalogNutrients = {
  calories: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbG: number | null;
  sugarG: number | null;
  fiberG: number | null;
  saltG: number | null;
};

export type CatalogFood = {
  /** Stable identity of the catalog row. Never rename: it derives the row id. */
  slug: string;
  name: string;
  nameEn: string;
  kind: FoodKind;
  baseUnit: BaseUnit;
  nutrients: CatalogNutrients;
  servings: CatalogServing[];
};

type Values = [
  calories: number | null,
  proteinG: number | null,
  fatG: number | null,
  carbG: number | null,
  sugarG: number | null,
  fiberG: number | null,
  saltG: number | null,
];

function food(
  slug: string,
  name: string,
  nameEn: string,
  kind: FoodKind,
  baseUnit: BaseUnit,
  [calories, proteinG, fatG, carbG, sugarG, fiberG, saltG]: Values,
  ...servings: CatalogServing[]
): CatalogFood {
  return {
    slug,
    name,
    nameEn,
    kind,
    baseUnit,
    nutrients: { calories, proteinG, fatG, carbG, sugarG, fiberG, saltG },
    servings,
  };
}

const serving = (quantity: number, label: string, labelEn: string): CatalogServing => ({
  kind: "serving",
  label,
  labelEn,
  quantity,
});

const pack = (quantity: number, label: string, labelEn: string): CatalogServing => ({
  kind: "package",
  label,
  labelEn,
  quantity,
});

/**
 * Shared food catalog (spec 7.1–7.3).
 *
 * General ingredients follow the Standard Tables of Food Composition in Japan
 * (edible portion; carbohydrate = sugar + dietary fibre,
 * salt = salt equivalent). Commercial products use typical label values for the
 * product type rather than any one brand; their sugar / fibre are left as
 * `null` where labels commonly omit them, so the catalog contains foods with
 * missing values (spec 7.2). Values are reference values, not guarantees.
 *
 * Columns: [kcal, protein g, fat g, carbohydrate g, sugar g, fibre g, salt g].
 */
export const catalogFoods: readonly CatalogFood[] = [
  // Grains
  food("rice-cooked", "ごはん(精白米)", "Cooked white rice", "ingredient", "g", [156, 2.5, 0.3, 37.1, 35.6, 1.5, 0], serving(150, "茶碗1杯", "1 bowl")),
  food("brown-rice-cooked", "ごはん(玄米)", "Cooked brown rice", "ingredient", "g", [152, 2.8, 1.0, 35.6, 34.2, 1.4, 0], serving(150, "茶碗1杯", "1 bowl")),
  food("white-bread", "食パン", "White bread", "ingredient", "g", [248, 8.9, 4.1, 46.4, 42.2, 4.2, 1.2], serving(60, "6枚切り1枚", "1 slice (6-cut)")),
  food("udon-boiled", "うどん(ゆで)", "Udon noodles, boiled", "ingredient", "g", [95, 2.6, 0.4, 21.6, 20.8, 0.8, 0.3], serving(250, "1玉", "1 portion")),
  food("soba-boiled", "そば(ゆで)", "Soba noodles, boiled", "ingredient", "g", [130, 4.8, 1.0, 26.0, 23.1, 2.9, 0], serving(200, "1玉", "1 portion")),
  food("spaghetti-boiled", "スパゲッティ(ゆで)", "Spaghetti, boiled", "ingredient", "g", [150, 5.8, 0.9, 32.2, 29.2, 3.0, 1.2], serving(240, "1人前", "1 serving")),
  food("oatmeal", "オートミール", "Oatmeal", "ingredient", "g", [350, 13.7, 5.7, 69.1, 59.7, 9.4, 0], serving(30, "1食分", "1 serving")),
  // Meat
  food("chicken-breast-skinless", "鶏むね肉(皮なし・生)", "Chicken breast, skinless, raw", "ingredient", "g", [105, 23.3, 1.9, 0.1, 0.1, 0, 0.1], serving(250, "1枚", "1 breast")),
  food("chicken-thigh-skin", "鶏もも肉(皮つき・生)", "Chicken thigh, with skin, raw", "ingredient", "g", [190, 16.6, 14.2, 0, 0, 0, 0.2], serving(250, "1枚", "1 thigh")),
  food("chicken-tender", "ささみ(生)", "Chicken tenderloin, raw", "ingredient", "g", [98, 23.9, 0.8, 0.1, 0.1, 0, 0.1], serving(50, "1本", "1 piece")),
  food("ground-chicken", "鶏ひき肉(生)", "Ground chicken, raw", "ingredient", "g", [171, 17.5, 12.0, 0, 0, 0, 0.1], pack(200, "1パック", "1 pack")),
  food("pork-loin", "豚ロース(脂身つき・生)", "Pork loin, raw", "ingredient", "g", [248, 19.3, 19.2, 0.2, 0.2, 0, 0.1], serving(100, "1枚(とんかつ用)", "1 cutlet")),
  food("pork-tenderloin", "豚ヒレ(生)", "Pork tenderloin, raw", "ingredient", "g", [118, 22.2, 3.7, 0.3, 0.3, 0, 0.1]),
  food("beef-round", "牛もも(脂身つき・生)", "Beef round, raw", "ingredient", "g", [196, 19.5, 13.3, 0.4, 0.4, 0, 0.1], serving(30, "薄切り1枚", "1 thin slice"), pack(200, "1パック", "1 pack")),
  food("ground-beef", "牛ひき肉(生)", "Ground beef, raw", "ingredient", "g", [251, 17.1, 21.1, 0.3, 0.3, 0, 0.2], pack(200, "1パック", "1 pack")),
  // Fish and seafood
  food("salmon", "しろさけ(生)", "Chum salmon, raw", "ingredient", "g", [124, 22.3, 4.1, 0.1, 0.1, 0, 0.2], serving(80, "1切れ", "1 fillet")),
  food("mackerel", "まさば(生)", "Mackerel, raw", "ingredient", "g", [211, 20.6, 16.8, 0.3, 0.3, 0, 0.3], serving(80, "1切れ", "1 fillet")),
  food("tuna-lean", "まぐろ赤身(生)", "Tuna, lean, raw", "ingredient", "g", [115, 26.4, 1.4, 0.1, 0.1, 0, 0.1], serving(60, "刺身5切れ", "5 slices sashimi")),
  food("shrimp", "えび(ブラックタイガー・生)", "Black tiger shrimp, raw", "ingredient", "g", [77, 18.4, 0.3, 0.3, 0.3, 0, 0.4], serving(20, "1尾", "1 shrimp")),
  // Eggs and dairy
  food("egg", "鶏卵(全卵・生)", "Egg, whole, raw", "ingredient", "g", [142, 12.2, 10.2, 0.4, 0.4, 0, 0.4], serving(50, "1個(M)", "1 egg (M)")),
  food("milk", "牛乳(普通牛乳)", "Whole milk", "ingredient", "ml", [63, 3.4, 3.9, 4.9, 4.9, 0, 0.1], serving(200, "コップ1杯", "1 glass")),
  food("plain-yogurt", "ヨーグルト(全脂無糖)", "Plain yogurt, whole milk", "ingredient", "g", [56, 3.6, 3.0, 4.9, 4.9, 0, 0.1], serving(100, "1食分", "1 serving")),
  food("processed-cheese", "プロセスチーズ", "Processed cheese", "ingredient", "g", [313, 22.7, 26.0, 1.3, 1.3, 0, 2.8], serving(20, "1切れ", "1 slice")),
  // Beans
  food("tofu-firm", "木綿豆腐", "Firm tofu", "ingredient", "g", [73, 7.0, 4.9, 1.5, 0.4, 1.1, 0], serving(150, "半丁", "half block")),
  food("tofu-silken", "絹ごし豆腐", "Silken tofu", "ingredient", "g", [56, 5.3, 3.5, 2.0, 1.1, 0.9, 0], serving(150, "半丁", "half block")),
  food("natto", "納豆", "Natto (fermented soybeans)", "ingredient", "g", [190, 16.5, 10.0, 12.1, 5.4, 6.7, 0], pack(45, "1パック", "1 pack")),
  food("soy-milk-plain", "豆乳(無調整)", "Soy milk, unsweetened", "ingredient", "ml", [44, 3.6, 2.0, 3.1, 2.9, 0.2, 0], serving(200, "コップ1杯", "1 glass")),
  // Vegetables, potatoes and mushrooms
  food("broccoli", "ブロッコリー(生)", "Broccoli, raw", "ingredient", "g", [37, 5.4, 0.6, 6.6, 1.5, 5.1, 0.1], serving(80, "1/3株", "1/3 head")),
  food("cabbage", "キャベツ(生)", "Cabbage, raw", "ingredient", "g", [21, 1.3, 0.2, 5.2, 3.4, 1.8, 0], serving(50, "葉1枚", "1 leaf")),
  food("tomato", "トマト(生)", "Tomato, raw", "ingredient", "g", [20, 0.7, 0.1, 4.7, 3.7, 1.0, 0], serving(150, "1個", "1 tomato")),
  food("spinach", "ほうれん草(生)", "Spinach, raw", "ingredient", "g", [18, 2.2, 0.4, 3.1, 0.3, 2.8, 0], serving(30, "1株", "1 plant"), serving(200, "1束", "1 bunch")),
  food("carrot", "にんじん(生)", "Carrot, raw", "ingredient", "g", [35, 0.7, 0.2, 9.3, 6.5, 2.8, 0.1], serving(150, "1本", "1 carrot")),
  food("onion", "たまねぎ(生)", "Onion, raw", "ingredient", "g", [33, 1.0, 0.1, 8.4, 6.9, 1.5, 0], serving(200, "1個", "1 onion")),
  food("bean-sprouts", "もやし(生)", "Bean sprouts, raw", "ingredient", "g", [15, 1.7, 0.1, 2.6, 1.3, 1.3, 0], pack(200, "1袋", "1 bag")),
  food("shimeji", "ぶなしめじ(生)", "Shimeji mushrooms, raw", "ingredient", "g", [26, 2.7, 0.5, 4.8, 1.8, 3.0, 0], pack(100, "1パック", "1 pack")),
  food("potato", "じゃがいも(生)", "Potato, raw", "ingredient", "g", [76, 1.6, 0.1, 17.6, 16.3, 1.3, 0], serving(130, "1個", "1 potato")),
  food("sweet-potato", "さつまいも(皮なし・生)", "Sweet potato, peeled, raw", "ingredient", "g", [134, 1.2, 0.2, 31.9, 29.7, 2.2, 0], serving(200, "1本", "1 sweet potato")),
  // Fruit, nuts and seeds
  food("banana", "バナナ", "Banana", "ingredient", "g", [93, 1.1, 0.2, 22.5, 21.4, 1.1, 0], serving(100, "1本", "1 banana")),
  food("apple", "りんご", "Apple", "ingredient", "g", [53, 0.1, 0.2, 15.5, 14.1, 1.4, 0], serving(250, "1個", "1 apple")),
  food("mandarin", "みかん", "Mandarin orange", "ingredient", "g", [49, 0.7, 0.1, 12.0, 11.0, 1.0, 0], serving(80, "1個", "1 mandarin")),
  food("avocado", "アボカド", "Avocado", "ingredient", "g", [178, 2.1, 17.5, 7.9, 2.3, 5.6, 0], serving(140, "1個", "1 avocado")),
  food("almonds", "アーモンド(乾)", "Almonds, dry", "ingredient", "g", [609, 19.6, 51.8, 20.9, 10.8, 10.1, 0], serving(25, "20粒", "20 almonds")),
  // Seasonings, oils and fats
  food("olive-oil", "オリーブオイル", "Olive oil", "ingredient", "g", [894, 0, 100, 0, 0, 0, 0], serving(12, "大さじ1", "1 tbsp")),
  food("miso", "米みそ(淡色辛みそ)", "Rice miso, light", "ingredient", "g", [182, 12.5, 6.0, 21.9, 17.0, 4.9, 12.4], serving(18, "大さじ1", "1 tbsp")),
  food("soy-sauce", "こいくちしょうゆ", "Soy sauce, dark", "ingredient", "g", [77, 7.7, 0, 7.9, 7.9, 0, 14.5], serving(18, "大さじ1", "1 tbsp")),
  food("sugar", "上白糖", "White sugar", "ingredient", "g", [391, 0, 0, 99.3, 99.3, 0, 0], serving(9, "大さじ1", "1 tbsp")),
  food("mayonnaise", "マヨネーズ(全卵型)", "Mayonnaise", "ingredient", "g", [668, 1.4, 76.0, 3.6, 3.6, 0, 1.9], serving(12, "大さじ1", "1 tbsp")),

  // Commercial: convenience store and deli
  food("salad-chicken-plain", "サラダチキン(プレーン)", "Ready-to-eat chicken breast, plain", "product", "g", [105, 23.8, 1.2, 0.3, null, null, 1.2], pack(110, "1袋", "1 pack")),
  food("onigiri-salmon", "おにぎり(鮭)", "Rice ball, salmon", "product", "g", [175, 4.0, 1.6, 36.0, null, null, 1.0], pack(110, "1個", "1 rice ball")),
  food("onigiri-tuna-mayo", "おにぎり(ツナマヨ)", "Rice ball, tuna mayo", "product", "g", [230, 4.5, 7.5, 35.0, null, null, 1.1], pack(110, "1個", "1 rice ball")),
  food("fried-chicken-karaage", "鶏のから揚げ(惣菜)", "Japanese fried chicken (karaage)", "product", "g", [250, 16.0, 15.0, 12.0, null, null, 1.5], serving(100, "5個", "5 pieces")),
  food("frozen-gyoza", "冷凍餃子", "Frozen gyoza", "product", "g", [220, 8.0, 11.0, 22.0, null, null, 1.1], serving(115, "5個", "5 pieces")),
  food("cup-noodles-soy", "カップ麺(しょうゆ味)", "Instant cup noodles, soy sauce", "product", "g", [445, 10.0, 18.5, 57.5, null, null, 6.5], pack(78, "1食", "1 cup")),
  food("melon-pan", "メロンパン", "Melon bread", "product", "g", [349, 6.7, 10.5, 59.9, 58.2, 1.7, 0.5], pack(100, "1個", "1 bun")),
  // Commercial: processed foods
  food("canned-tuna-water", "ツナ缶(水煮)", "Canned tuna in water", "product", "g", [70, 16.0, 0.7, 0.2, 0.2, 0, 0.5], pack(70, "1缶", "1 can")),
  food("canned-mackerel-water", "さば缶(水煮)", "Canned mackerel in water", "product", "g", [174, 20.9, 10.7, 0.2, 0.2, 0, 0.9], pack(190, "1缶", "1 can")),
  food("chikuwa", "焼きちくわ", "Chikuwa (grilled fish cake)", "product", "g", [119, 12.2, 2.0, 13.5, 13.5, 0, 2.1], serving(30, "1本", "1 stick")),
  food("bacon", "ベーコン", "Bacon", "product", "g", [400, 12.9, 39.1, 0.3, 0.3, 0, 2.0], serving(17, "1枚", "1 slice")),
  food("ham-loin", "ロースハム", "Loin ham", "product", "g", [211, 18.6, 14.5, 2.0, 2.0, 0, 2.3], serving(10, "1枚", "1 slice")),
  food("greek-yogurt-plain", "ギリシャヨーグルト(無脂肪・プレーン)", "Greek yogurt, nonfat, plain", "product", "g", [81, 9.1, 0, 10.8, null, null, 0.1], pack(113, "1個", "1 cup")),
  food("cornflakes", "コーンフレーク", "Cornflakes", "product", "g", [380, 7.8, 1.7, 83.6, 81.2, 2.4, 2.1], serving(40, "1食分", "1 serving")),
  food("granola", "グラノーラ", "Granola", "product", "g", [450, 8.0, 17.0, 70.0, null, null, 0.3], serving(50, "1食分", "1 serving")),
  // Commercial: snacks and sweets
  food("potato-chips-salted", "ポテトチップス(うすしお)", "Potato chips, lightly salted", "product", "g", [541, 4.7, 35.2, 54.7, 50.5, 4.2, 1.0], pack(60, "1袋", "1 bag")),
  food("milk-chocolate", "ミルクチョコレート", "Milk chocolate", "product", "g", [550, 5.8, 34.1, 55.8, 51.9, 3.9, 0.2], pack(50, "1枚", "1 bar")),
  // Commercial: nutritional supplements
  food("whey-protein-plain", "ホエイプロテイン(プレーン・粉末)", "Whey protein powder, plain", "product", "g", [400, 75.0, 6.0, 10.0, null, null, 0.8], serving(30, "1杯", "1 scoop")),
  food("protein-bar-chocolate", "プロテインバー(チョコ)", "Protein bar, chocolate", "product", "g", [420, 30.0, 18.0, 38.0, 25.0, 13.0, 0.6], pack(45, "1本", "1 bar")),
  food("energy-jelly-drink", "ゼリー飲料(エネルギー)", "Energy jelly drink", "product", "g", [100, 0, 0, 25.0, 25.0, 0, 0], pack(180, "1袋", "1 pouch")),
  food("protein-drink", "プロテイン飲料", "Protein drink", "product", "ml", [51, 7.5, 0, 5.1, null, null, 0.12], pack(200, "1本", "1 bottle")),
  // Commercial: drinks
  food("canned-coffee-low-sugar", "缶コーヒー(微糖)", "Canned coffee, low sugar", "product", "ml", [22, 0.7, 0.6, 3.4, null, null, 0.1], pack(185, "1缶", "1 can")),
  food("sports-drink", "スポーツドリンク", "Sports drink", "product", "ml", [25, 0, 0, 6.2, null, null, 0.1], pack(500, "1本", "1 bottle")),
  food("cola", "コーラ", "Cola", "product", "ml", [45, 0, 0, 11.3, 11.3, 0, 0], pack(500, "1本", "1 bottle")),
  food("orange-juice", "オレンジジュース(果汁100%)", "Orange juice, 100%", "product", "ml", [45, 0.7, 0.1, 10.7, 10.5, 0.2, 0], serving(200, "コップ1杯", "1 glass")),
  food("soy-milk-adjusted", "調製豆乳", "Soy milk, sweetened", "product", "ml", [63, 3.2, 3.6, 4.8, 4.5, 0.3, 0.1], pack(200, "1本", "1 carton")),
  food("vegetable-juice", "野菜ジュース", "Vegetable juice", "product", "ml", [18, 0.6, 0.1, 4.3, 3.6, 0.7, 0.2], pack(200, "1本", "1 carton")),
  food("energy-drink", "エナジードリンク", "Energy drink", "product", "ml", [46, 0, 0, 11.0, null, null, 0.2], pack(250, "1缶", "1 can")),
  food("green-tea-bottled", "緑茶(ペットボトル)", "Green tea, bottled", "product", "ml", [0, 0, 0, 0, null, null, 0.02], pack(500, "1本", "1 bottle")),
];
