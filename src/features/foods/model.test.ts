import { describe, expect, it } from "vitest";

import { FOOD_SEARCH_MAX, type Food } from "@/shared/foods";

import {
  draftFromFood,
  EMPTY_DRAFT,
  filtersFromSearchParams,
  filtersToSearchParams,
  foodName,
  formatNutrient,
  listPath,
  moveId,
  parseAmount,
  quantityError,
  servingLabel,
  toCreateBody,
  toUpdateBody,
  validateDraft,
  validateServing,
  type FoodDraft,
} from "./model";

const food: Food = {
  id: "f1",
  name: "サラダチキン(プレーン)",
  nameEn: "Ready-to-eat chicken breast, plain",
  kind: "product",
  baseUnit: "g",
  calories: 105,
  proteinG: 23.8,
  fatG: 1.2,
  carbG: 0.3,
  sugarG: null,
  fiberG: null,
  saltG: 1.2,
  servings: [{ id: "s1", kind: "package", label: "1袋", labelEn: "1 pack", quantity: 110 }],
  common: true,
  archived: false,
  version: 1,
};

const filled: FoodDraft = {
  ...EMPTY_DRAFT,
  name: "  自家製プロテイン  ",
  nutrients: { calories: "380", proteinG: "75", fatG: "6", carbG: "8", sugarG: "", fiberG: "1.5", saltG: "" },
};

describe("names", () => {
  it("uses the English name and label of a common food in English, the stored ones otherwise", () => {
    expect(foodName(food, "en")).toBe("Ready-to-eat chicken breast, plain");
    expect(foodName(food, "ja")).toBe("サラダチキン(プレーン)");
    expect(foodName({ ...food, nameEn: null }, "en")).toBe("サラダチキン(プレーン)");
    expect(servingLabel(food.servings[0]!, "en")).toBe("1 pack");
    expect(servingLabel({ ...food.servings[0]!, labelEn: null }, "en")).toBe("1袋");
  });
});

describe("filters and the list request", () => {
  it("round-trips the URL query and ignores unknown values", () => {
    const filters = filtersFromSearchParams(new URLSearchParams("q=rice&archived=1&x=1"));
    expect(filters).toEqual({ query: "rice", archived: true });
    expect(filtersToSearchParams(filters).toString()).toBe("q=rice&archived=1");
    expect(filtersFromSearchParams(new URLSearchParams("archived=yes"))).toEqual({ query: "", archived: false });
    expect(filtersToSearchParams({ query: "", archived: false }).toString()).toBe("");
  });

  it("sends the trimmed search text, clipped to the API's limit, and asks for archived foods only when shown", () => {
    expect(listPath({ query: "  ご飯 ", archived: false })).toBe(`/api/v1/foods?q=${encodeURIComponent("ご飯")}`);
    expect(listPath({ query: "", archived: true })).toBe("/api/v1/foods?includeArchived=true");
    const long = "あ".repeat(FOOD_SEARCH_MAX + 20);
    expect(new URL(listPath({ query: long, archived: false }), "http://x").searchParams.get("q")).toHaveLength(FOOD_SEARCH_MAX);
  });
});

describe("amounts", () => {
  it("parses half- and full-width decimals and refuses anything else", () => {
    expect(parseAmount("150")).toBe(150);
    expect(parseAmount(" 12.5 ")).toBe(12.5);
    expect(parseAmount("１２．５")).toBe(12.5);
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("-1")).toBeNull();
    expect(parseAmount("1e3")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
  });


  it("formats a value in the UI language and a missing one as no data", () => {
    expect(formatNutrient(1234.5, "calories", "ja")).toBe("1,235");
    expect(formatNutrient(35.74, "proteinG", "en")).toBe("35.7");
    expect(formatNutrient(null, "sugarG", "ja")).toBeNull();
    expect(formatNutrient(0, "saltG", "ja")).toBe("0");
    expect(formatNutrient(0.125, "saltG", "ja", { exact: true })).toBe("0.125");
  });

  it("accepts an intake quantity above 0 with at most 3 decimals", () => {
    expect(quantityError("150")).toBeNull();
    expect(quantityError("")).toBe("required");
    expect(quantityError("0")).toBe("positive");
    expect(quantityError("abc")).toBe("invalid");
    expect(quantityError("1.2345")).toBe("decimals");
    expect(quantityError("100001")).toBe("max");
  });
});

describe("the food form", () => {
  it("requires a name and the four required nutrients, and leaves sugar, fiber and salt optional", () => {
    expect(validateDraft(EMPTY_DRAFT)).toEqual({
      name: "required",
      calories: "required",
      proteinG: "required",
      fatG: "required",
      carbG: "required",
    });
    expect(validateDraft(filled)).toEqual({});
  });

  it("checks numbers, bounds by base unit and decimal places like the API", () => {
    const errors = validateDraft({
      ...filled,
      name: "x".repeat(121),
      nutrients: { calories: "99.001", proteinG: "abc", fatG: "100.5", carbG: "1.2345", sugarG: "-1", fiberG: "", saltG: "" },
    });
    expect(errors).toEqual({ name: "tooLong", calories: "decimals", proteinG: "invalid", fatG: "max", carbG: "decimals", sugarG: "invalid" });
    expect(validateDraft({ ...filled, nutrients: { ...filled.nutrients, calories: "1001" } }).calories).toBe("max");
    // ml foods allow up to 200 g per 100 ml (density 2.0).
    expect(validateDraft({ ...filled, baseUnit: "ml", nutrients: { ...filled.nutrients, fatG: "150" } })).toEqual({});
    expect(validateDraft({ ...filled, baseUnit: "ml", nutrients: { ...filled.nutrients, fatG: "200.1" } }).fatG).toBe("max");
  });

  it("checks the conversion candidates of a new food, and their count", () => {
    const draft: FoodDraft = { ...filled, servings: [{ key: "a", kind: "serving", label: "", quantity: "0" }] };
    expect(validateDraft(draft)).toEqual({ servings: { a: { label: "required", quantity: "positive" } } });
    expect(validateServing({ key: "b", kind: "package", label: "1袋", quantity: "30" })).toEqual({});
    expect(validateServing({ key: "b", kind: "package", label: "x".repeat(65), quantity: "100001" })).toEqual({ label: "tooLong", quantity: "max" });
  });

  it("builds the create body: trimmed name, numbers, empty optional nutrients as null, candidates in order", () => {
    const body = toCreateBody({
      ...filled,
      baseUnit: "ml",
      servings: [
        { key: "a", kind: "package", label: " 1本 ", quantity: "500" },
        { key: "b", kind: "serving", label: "コップ1杯", quantity: "200" },
      ],
    });
    expect(body).toEqual({
      name: "自家製プロテイン",
      baseUnit: "ml",
      calories: 380,
      proteinG: 75,
      fatG: 6,
      carbG: 8,
      sugarG: null,
      fiberG: 1.5,
      saltG: null,
      servings: [
        { kind: "package", label: "1本", quantity: 500 },
        { kind: "serving", label: "コップ1杯", quantity: 200 },
      ],
    });
  });

  it("builds the edit body with the version, every nutrient (an emptied optional one clears to null) and no base unit", () => {
    const own: Food = { ...food, common: false, nameEn: null, kind: null, version: 4, sugarG: 2 };
    const draft = draftFromFood(own);
    expect(draft.nutrients).toEqual({ calories: "105", proteinG: "23.8", fatG: "1.2", carbG: "0.3", sugarG: "2", fiberG: "", saltG: "1.2" });
    expect(draft.servings).toEqual([]);
    const body = toUpdateBody({ ...draft, nutrients: { ...draft.nutrients, sugarG: "" } }, own);
    expect(body).toEqual({ version: 4, name: own.name, calories: 105, proteinG: 23.8, fatG: 1.2, carbG: 0.3, sugarG: null, fiberG: null, saltG: 1.2 });
    expect(body).not.toHaveProperty("baseUnit");
  });
});

describe("reordering", () => {
  it("moves an id up or down and refuses moves past the ends", () => {
    expect(moveId(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(moveId(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(moveId(["a", "b", "c"], "a", -1)).toBeNull();
    expect(moveId(["a", "b", "c"], "c", 1)).toBeNull();
    expect(moveId(["a", "b"], "z", 1)).toBeNull();
  });
});
