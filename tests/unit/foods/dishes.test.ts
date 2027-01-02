import { describe, expect, it } from "vitest";

import { catalogDishComponentRows, catalogFoodRows, catalogId, catalogServingRows, dishServingId, seedDishContext } from "@/server/db/seed";
import { dishesData, dishNutrients, formatDishes, validateDishes, type DishContext } from "@/server/db/seed-data/dishes";
import type { CatalogNutrients } from "@/server/db/seed-data/foods";
import { mextNames } from "@/server/db/seed-data/mext-names";
import { mextPortions } from "@/server/db/seed-data/mext-portions";

import { EVERYDAY_DISHES } from "./everyday-dishes";

/**
 * FOOD-16 (DESIGN-8 3.2): recipe dishes, drafted in a Claude Code session as
 * catalog foods with grams for one portion, committed as dishes.json. Their
 * values are computed in code from the components' values, never written in
 * the file: the validator takes no number but grams.
 */

const n = (calories: number | null, proteinG: number | null, fatG: number | null, carbG: number | null, sugarG: number | null, fiberG: number | null, saltG: number | null): CatalogNutrients => ({
  calories,
  proteinG,
  fatG,
  carbG,
  sugarG,
  fiberG,
  saltG,
});

// Per 100 g, as the 2023 tables give them (mext-2023.json).
const RICE = n(156, 2.5, 0.3, 37.1, 35.6, 1.5, 0); // 01088 ごはん(精白米)
const BEEF_CURRY = n(119, 2.4, 9, 8.1, 7.2, 0.9, 1.7); // 18001 ビーフカレー
const EGG = n(142, 12.2, 10.2, 0.4, 0.4, 0, 0.4); // 12004 鶏卵(全卵・生)
const SOY_SAUCE = n(76, 7.7, 0, 7.9, 7.9, 0, 14.5); // 17007 こいくちしょうゆ
const SILKEN_TOFU = n(56, 5.3, 3.5, 2, 1.1, 0.9, 0); // 04033 絹ごし豆腐
const GREEN_ONION = n(29, 1.9, 0.3, 6.5, 3.3, 3.2, 0); // 06227 青ねぎ(生)
const GINGER = n(28, 0.9, 0.3, 6.6, 4.5, 2.1, 0); // 06103 しょうが(皮なし・生)
const BONITO_FLAKES = n(327, 75.7, 3.2, 0.4, 0.4, 0, 1.2); // 10092 かつお削り節
const FRIED_TOFU = n(377, 23.4, 34.4, 0.4, null, 1.3, 0); // 04040 油揚げ(生): no 糖質 (below 0)

describe("dishNutrients (FOOD-16)", () => {
  it("is the per-100 g value of the summed components for three dishes, as summed by hand", () => {
    // カレーライス, 450 g: 250 g rice + 200 g beef curry. kcal 390 + 238 = 628 → 628 / 4.5 = 139.555…
    // P 6.25 + 4.8 = 11.05 → 2.4555…; F 0.75 + 18 = 18.75 → 4.1666…; C 92.75 + 16.2 = 108.95 → 24.2111…;
    // 糖質 89 + 14.4 = 103.4 → 22.9777…; fibre 3.75 + 1.8 = 5.55 → 1.2333…; salt 0 + 3.4 = 3.4 → 0.7555…
    expect(dishNutrients([{ nutrients: RICE, grams: 250 }, { nutrients: BEEF_CURRY, grams: 200 }], 450)).toEqual(n(139.56, 2.456, 4.167, 24.211, 22.978, 1.233, 0.756));
    // 卵かけごはん, 205 g: 150 g rice + 50 g egg + 5 g soy sauce. kcal 234 + 71 + 3.8 = 308.8 → 150.634…;
    // P 3.75 + 6.1 + 0.385 = 10.235 → 4.9926…; F 0.45 + 5.1 = 5.55 → 2.7073…; C 55.65 + 0.2 + 0.395 = 56.245 → 27.4365…;
    // 糖質 53.4 + 0.2 + 0.395 = 53.995 → 26.3390…; fibre 2.25 → 1.0975…; salt 0.2 + 0.725 = 0.925 → 0.4512…
    expect(
      dishNutrients(
        [
          { nutrients: RICE, grams: 150 },
          { nutrients: EGG, grams: 50 },
          { nutrients: SOY_SAUCE, grams: 5 },
        ],
        205,
      ),
    ).toEqual(n(150.63, 4.993, 2.707, 27.437, 26.339, 1.098, 0.451));
    // 冷奴, 160.5 g: 150 g silken tofu + 3 g green onion + 2 g ginger + 0.5 g bonito flakes + 5 g soy sauce.
    // kcal 84 + 0.87 + 0.56 + 1.635 + 3.8 = 90.865 → 56.6137…; P 7.95 + 0.057 + 0.018 + 0.3785 + 0.385 = 8.7885 → 5.4757…;
    // F 5.25 + 0.009 + 0.006 + 0.016 = 5.281 → 3.2903…; C 3 + 0.195 + 0.132 + 0.002 + 0.395 = 3.724 → 2.3202…;
    // 糖質 1.65 + 0.099 + 0.09 + 0.002 + 0.395 = 2.236 → 1.3931…; fibre 1.35 + 0.096 + 0.042 = 1.488 → 0.9271…;
    // salt 0.006 + 0.725 = 0.731 → 0.4554…
    expect(
      dishNutrients(
        [
          { nutrients: SILKEN_TOFU, grams: 150 },
          { nutrients: GREEN_ONION, grams: 3 },
          { nutrients: GINGER, grams: 2 },
          { nutrients: BONITO_FLAKES, grams: 0.5 },
          { nutrients: SOY_SAUCE, grams: 5 },
        ],
        160.5,
      ),
    ).toEqual(n(56.61, 5.476, 3.29, 2.32, 1.393, 0.927, 0.455));
  });

  it("makes a value missing when any component lacks it, and keeps the others", () => {
    // 味噌汁 fillings, 35 g: 30 g silken tofu + 5 g fried tofu. kcal 16.8 + 18.85 = 35.65 → 101.857…;
    // P 1.59 + 1.17 = 2.76 → 7.8857…; F 1.05 + 1.72 = 2.77 → 7.9142…; C 0.6 + 0.02 = 0.62 → 1.7714…;
    // fibre 0.27 + 0.065 = 0.335 → 0.9571…; 糖質: the fried tofu has none, so the dish has none (not 0.33 + nothing).
    expect(dishNutrients([{ nutrients: SILKEN_TOFU, grams: 30 }, { nutrients: FRIED_TOFU, grams: 5 }], 35)).toEqual(n(101.86, 7.886, 7.914, 1.771, null, 0.957, 0));
    expect(dishNutrients([{ nutrients: RICE, grams: 100 }, { nutrients: n(null, null, null, null, null, null, null), grams: 1 }], 101)).toEqual(n(null, null, null, null, null, null, null));
  });

  it("divides by the cooked weight, not the sum of the raw grams (water added, or lost)", () => {
    expect(dishNutrients([{ nutrients: n(100, 10, 0, 0, 0, 0, 1), grams: 50 }], 200).calories).toBe(25);
    expect(dishNutrients([{ nutrients: n(100, 10, 0, 0, 0, 0, 1), grams: 50 }], 40).calories).toBe(125);
  });

  it("rounds once, half up, to the column scale on exact decimals (1.005 kcal is 1.01, not float's 1.00)", () => {
    // 201 kcal × 1 g / 200 g = 1.005 kcal per 100 g exactly; as floats 2.01 × 100 / 200 is 1.00499….
    expect(dishNutrients([{ nutrients: n(201, 0, 0, 0, 0, 0, 0), grams: 1 }], 200)).toEqual(n(1.01, 0, 0, 0, 0, 0, 0));
    // 100 × 1 g / 800 g = 0.125 per 100 g: kcal (2 decimals) rounds up to 0.13, grams (3 decimals) keep it.
    expect(dishNutrients([{ nutrients: n(100, 100, 0, 0, 0, 0, 0), grams: 1 }], 800)).toEqual(n(0.13, 0.125, 0, 0, 0, 0, 0));
    expect(dishNutrients([{ nutrients: n(0, 0.0015, 0, 0, 0, 0, 0), grams: 100 }], 100).proteinG).toBe(0.002);
  });
});

const CONTEXT: DishContext = {
  foods: new Map([
    ["rice-cooked", { origin: "table" }],
    ["mext-18001", { origin: "table" }],
    ["egg", { origin: "table" }],
    ["milk", { origin: "typical" }],
  ]),
  otherNames: [{ name: "ビーフカレー", nameEn: "Beef curry" }],
};

const valid = () => ({
  about: "dishes",
  dishes: [
    {
      slug: "dish-curry-rice",
      name: "カレーライス",
      nameEn: "Curry and rice",
      aliases: ["カレー"],
      portion: { label: "1皿", labelEn: "1 plate" },
      grams: 450,
      components: [
        { food: "rice-cooked", grams: 250 },
        { food: "mext-18001", grams: 200 },
      ],
    },
    {
      slug: "dish-tamago-kake-gohan",
      name: "卵かけごはん",
      nameEn: "Rice with raw egg",
      reading: "たまごかけごはん",
      aliasesEn: ["TKG"],
      portion: { label: "1杯", labelEn: "1 bowl" },
      grams: 201,
      components: [
        { food: "rice-cooked", grams: 150 },
        { food: "egg", grams: 50.5 },
      ],
    },
  ],
});

type Entry = Record<string, unknown>;
const withDish = (i: number, change: (dish: Entry) => void) => {
  const file = valid();
  change(file.dishes[i] as unknown as Entry);
  return file;
};

describe("validateDishes (FOOD-16)", () => {
  it("accepts a well-formed file", () => {
    expect(validateDishes(valid(), CONTEXT)).toEqual([]);
  });

  it("rejects a number anywhere but a dish's or a component's grams: a written nutrient never comes in", () => {
    expect(validateDishes(withDish(0, (d) => (d.calories = 628)), CONTEXT)).toEqual([
      "$.dishes[0].calories: number field (only grams are numbers)",
      "$.dishes[0] (dish-curry-rice).calories: unknown key",
    ]);
    expect(validateDishes(withDish(0, (d) => ((d.portion as Entry).grams = 450)), CONTEXT)).toContain("$.dishes[0].portion.grams: number field (only grams are numbers)");
    expect(validateDishes(withDish(0, (d) => ((d.components as Entry[])[0]!.kcal = 390)), CONTEXT)).toContain("$.dishes[0].components[0].kcal: number field (only grams are numbers)");
    expect(validateDishes(withDish(1, (d) => (d.reading = null)), CONTEXT)).toContain("$.dishes[1].reading: null field (only grams are numbers)");
  });

  it("needs every component to name a table food of the catalog, once", () => {
    const at = (food: string) => validateDishes(withDish(0, (d) => ((d.components as Entry[])[1]!.food = food)), CONTEXT);
    expect(at("mext-99999")).toEqual(["$.dishes[0] (dish-curry-rice).components[1]: no catalog food mext-99999"]);
    expect(at("milk")).toEqual(["$.dishes[0] (dish-curry-rice).components[1]: milk is not a table food (typical)"]);
    expect(at("rice-cooked")).toEqual(["$.dishes[0] (dish-curry-rice).components[1]: rice-cooked repeated"]);
    expect(at("dish-tamago-kake-gohan")).toEqual(["$.dishes[0] (dish-curry-rice).components[1]: dish-tamago-kake-gohan is a dish, not a table food"]);
    expect(validateDishes(withDish(0, (d) => (d.components = [])), CONTEXT)).toEqual(["$.dishes[0] (dish-curry-rice).components: 1 to 30 components"]);
  });

  it("keeps grams within an amount's bounds, and the cooked weight between half and 4 times the components' grams", () => {
    const component = (grams: unknown) => validateDishes(withDish(0, (d) => ((d.components as Entry[])[0]!.grams = grams)), CONTEXT);
    expect(component(0)).toEqual(["$.dishes[0] (dish-curry-rice).components[0].grams: must be > 0 and at most 100000"]);
    expect(component(0.0005)).toEqual(["$.dishes[0] (dish-curry-rice).components[0].grams: more than 3 decimals"]);
    expect(component("250")).toEqual(["$.dishes[0] (dish-curry-rice).components[0].grams: missing or not a number"]);
    const total = (grams: unknown) => validateDishes(withDish(0, (d) => (d.grams = grams)), CONTEXT);
    expect(total(-1)).toEqual(["$.dishes[0] (dish-curry-rice).grams: must be > 0 and at most 100000"]);
    expect(total(224.999)).toEqual(["$.dishes[0] (dish-curry-rice).grams: 224.999 g is less than half of its components' 450 g"]);
    expect(total(225)).toEqual([]);
    // Water added (soups: the highest real ratio is about 3.5) stays under 4 times; past it is a typing mistake.
    expect(total(1800)).toEqual([]);
    expect(total(1800.001)).toEqual(["$.dishes[0] (dish-curry-rice).grams: 1800.001 g is more than 4 times its components' 450 g"]);
  });

  it("needs the cooked weight in whole grams: the portion reads 「約 314 g」, not a weighed 313.6 g (FOOD-19)", () => {
    const total = (grams: unknown) => validateDishes(withDish(0, (d) => (d.grams = grams)), CONTEXT);
    expect(total(450.5)).toEqual(["$.dishes[0] (dish-curry-rice).grams: 450.5 g is not a whole number of grams"]);
    expect(total(449.999)).toEqual(["$.dishes[0] (dish-curry-rice).grams: 449.999 g is not a whole number of grams"]);
    expect(total(451)).toEqual([]);
    // A component keeps its decimals (0.5 g of salt).
    expect(validateDishes(withDish(0, (d) => ((d.components as Entry[])[0]!.grams = 250.5)), CONTEXT)).toEqual([]);
  });

  it("needs a dish- slug and names no other common food or dish has, compared as searches compare them", () => {
    expect(validateDishes(withDish(0, (d) => (d.slug = "curry-rice")), CONTEXT)).toEqual(["$.dishes[0] (curry-rice).slug: not dish-<lowercase words>"]);
    expect(validateDishes(withDish(1, (d) => (d.slug = "dish-curry-rice")), CONTEXT)).toEqual(["$.dishes[1] (dish-curry-rice): repeated slug"]);
    expect(validateDishes(withDish(0, (d) => (d.name = "ビーフ カレー")), CONTEXT)).toEqual(["$.dishes[0] (dish-curry-rice).name: 「ビーフ カレー」 is also the name of another common food"]);
    expect(validateDishes(withDish(1, (d) => (d.nameEn = "curry and RICE")), CONTEXT)).toEqual(["$.dishes[1] (dish-tamago-kake-gohan).nameEn: 「curry and RICE」 is also the name of dish-curry-rice"]);
  });

  it("checks the texts: a hiragana reading, 1–4 aliases, 1–3 English aliases, a short portion label", () => {
    expect(validateDishes(withDish(1, (d) => (d.reading = "タマゴ")), CONTEXT)).toEqual(["$.dishes[1] (dish-tamago-kake-gohan).reading: not hiragana"]);
    expect(validateDishes(withDish(0, (d) => (d.aliases = ["a", "b", "c", "d", "e"])), CONTEXT)).toEqual(["$.dishes[0] (dish-curry-rice).aliases: 1 to 4 texts"]);
    expect(validateDishes(withDish(0, (d) => (d.aliasesEn = [])), CONTEXT)).toEqual(["$.dishes[0] (dish-curry-rice).aliasesEn: 1 to 3 texts"]);
    expect(validateDishes(withDish(0, (d) => ((d.portion as Entry).label = "")), CONTEXT)).toEqual(["$.dishes[0] (dish-curry-rice).portion.label: missing or blank"]);
    expect(validateDishes(withDish(0, (d) => ((d.portion as Entry).labelEn = "x".repeat(65))), CONTEXT)).toEqual(["$.dishes[0] (dish-curry-rice).portion.labelEn: longer than 64"]);
    expect(validateDishes(withDish(0, (d) => (d.name = " カレーライス")), CONTEXT)).toEqual(["$.dishes[0] (dish-curry-rice).name: missing or blank"]);
  });
});

describe("the committed dishes (FOOD-16)", () => {
  it("are valid for the committed catalog: every component slug exists and is a table food", () => {
    expect(validateDishes(dishesData, seedDishContext())).toEqual([]);
  });

  it("are in the canonical form, one dish per line", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/server/db/seed-data/dishes.json", "utf8")).toBe(formatDishes(dishesData));
  });

  it("hold every dish of the everyday list (written apart from the file), about 200 in all", () => {
    const names = new Set(dishesData.dishes.map((dish) => dish.name));
    expect(EVERYDAY_DISHES.filter((name) => !names.has(name))).toEqual([]);
    expect(EVERYDAY_DISHES.length).toBeGreaterThanOrEqual(200);
    expect(new Set(EVERYDAY_DISHES).size).toBe(EVERYDAY_DISHES.length);
  });

  it("become recipe foods of the catalog, valued from their components' rows, with one estimate portion", () => {
    const rows = catalogFoodRows();
    const bySlug = new Map(rows.map((row) => [row.catalogSlug!, row]));
    const servings = catalogServingRows();
    const components = catalogDishComponentRows();
    for (const dish of dishesData.dishes) {
      const row = bySlug.get(dish.slug)!;
      expect(row, dish.slug).toMatchObject({ id: catalogId("food", dish.slug), origin: "recipe", kind: "product", baseUnit: "g", name: dish.name, nameEn: dish.nameEn, sourceRef: null });
      const values = dishNutrients(
        dish.components.map((component) => ({ nutrients: bySlug.get(component.food)! as CatalogNutrients, grams: component.grams })),
        dish.grams,
      );
      expect({ calories: row.calories, proteinG: row.proteinG, fatG: row.fatG, carbG: row.carbG, sugarG: row.sugarG, fiberG: row.fiberG, saltG: row.saltG }, dish.slug).toEqual(values);
      expect(row.caloriesSrc, dish.slug).toBe(values.calories === null ? null : "recipe");
      expect(row.sugarSrc, dish.slug).toBe(values.sugarG === null ? null : "recipe");
      expect(servings.filter((serving) => serving.foodId === row.id)).toEqual([
        { id: dishServingId(dish.slug, dish.portion.label), ownerId: null, foodId: row.id, kind: "serving", label: dish.portion.label, labelEn: dish.portion.labelEn, quantity: dish.grams, position: 0, provenance: "estimate" },
      ]);
      expect(components.filter((component) => component.dishFoodId === row.id)).toEqual(
        dish.components.map((component, position) => ({ dishFoodId: row.id, foodId: catalogId("food", component.food), grams: component.grams, position })),
      );
    }
  });

  it("give 梅茶漬け a whole number of grams (FOOD-19)", () => {
    const dish = dishesData.dishes.find((entry) => entry.slug === "dish-ume-chazuke")!;
    expect(Number.isInteger(dish.grams), String(dish.grams)).toBe(true);
  });

  // FOOD-19: the rice bowls topped with a group 18 food (the tables' 親子丼の具, 牛飯の具, 八宝菜, 麻婆豆腐) carry
  // a bowl's worth of it, so salt per bowl is in the common range for a 丼 (2 to 4.5 g), not 1.6 to 1.8 g.
  it.each([
    ["dish-oyakodon", "mext-18030"],
    ["dish-gyudon", "mext-18031"],
    ["dish-chukadon", "mext-18048"],
    ["dish-mabo-don", "mext-18049"],
  ])("give %s a bowl's worth of %s: 200–300 g, 2–4.5 g salt per bowl", (slug, topping) => {
    const dish = dishesData.dishes.find((entry) => entry.slug === slug)!;
    const grams = dish.components.find((component) => component.food === topping)!.grams;
    expect(grams).toBeGreaterThanOrEqual(200);
    expect(grams).toBeLessThanOrEqual(300);
    const row = catalogFoodRows().find((food) => food.catalogSlug === slug)!;
    const salt = (Number(row.saltG) * dish.grams) / 100;
    expect(salt, String(salt)).toBeGreaterThanOrEqual(2);
    expect(salt, String(salt)).toBeLessThanOrEqual(4.5);
  });

  // FOOD-20: a table food that is a bowl's topping (の具) offers the amount its bowl uses as its portion, so
  // logging 「牛丼の具 1人分」 and 「牛丼」 count the same topping.
  it.each([
    ["dish-oyakodon", "18030", 250],
    ["dish-gyudon", "18031", 220],
  ])("give the topping of %s (食品番号 %s) the grams its bowl uses, %i g, as its first portion", (slug, ref, grams) => {
    const dish = dishesData.dishes.find((entry) => entry.slug === slug)!;
    expect(dish.components.find((component) => component.food === `mext-${ref}`)!.grams).toBe(grams);
    expect(mextPortions.foods.find((entry) => entry.ref === ref)!.portions[0]!.grams).toBe(grams);
  });

  it("give every topping (の具) a dish uses the dish's grams as its first portion", () => {
    const toppings = mextNames.foods.filter((food) => food.name.endsWith("の具"));
    expect(toppings.length).toBeGreaterThan(0);
    for (const topping of toppings) {
      for (const dish of dishesData.dishes) {
        const component = dish.components.find((entry) => entry.food === `mext-${topping.ref}`);
        if (!component) continue;
        expect(mextPortions.foods.find((entry) => entry.ref === topping.ref)?.portions[0]?.grams, `${topping.name} in ${dish.slug}`).toBe(component.grams);
      }
    }
  });

  it("include a dish whose component lacks 糖質 as a dish without 糖質 (味噌汁(大根と油揚げ): 油揚げ has none)", () => {
    const row = catalogFoodRows().find((food) => food.catalogSlug === "dish-miso-soup-daikon-aburaage")!;
    expect(row.sugarG).toBeNull();
    expect(row.sugarSrc).toBeNull();
    expect(row.calories).not.toBeNull();
  });
});
