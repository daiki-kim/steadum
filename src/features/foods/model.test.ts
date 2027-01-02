import { describe, expect, it } from "vitest";

import { FOOD_SEARCH_MAX, type Food } from "@/shared/foods";

import {
  activeBasis,
  convertedCalories,
  copyDraft,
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
  origin: "typical",
  sources: { calories: "typical", proteinG: "typical", fatG: "typical", carbG: "typical", sugarG: null, fiberG: null, saltG: "typical" },
  baseUnit: "g",
  calories: 105,
  proteinG: 23.8,
  fatG: 1.2,
  carbG: 0.3,
  sugarG: null,
  fiberG: null,
  saltG: 1.2,
  servings: [{ id: "s1", kind: "package", label: "1袋", labelEn: "1 pack", quantity: 110, provenance: "estimate" }],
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

describe("copyDraft (FOOD-18: a common food copied to the user's own)", () => {
  const table: Food = {
    ...food,
    name: "ごはん(精白米)",
    nameEn: "Cooked white rice",
    kind: "ingredient",
    origin: "table",
    sources: { calories: "table", proteinG: "table", fatG: "table", carbG: "table", sugarG: "derived", fiberG: "table", saltG: null },
    calories: 156,
    proteinG: 2.5,
    fatG: 0.3,
    carbG: 37.1,
    sugarG: 35.6,
    fiberG: 1.5,
    saltG: null,
    servings: [
      { id: "s1", kind: "serving", label: "茶碗1杯", labelEn: "1 bowl", quantity: 150, provenance: "estimate" },
      { id: "s2", kind: "package", label: "おにぎり1個", labelEn: null, quantity: 100.5, provenance: "estimate" },
    ],
  };

  it("fills every value per 100 as shown, the derived sugar included, and keeps a missing one empty (no data, never 0)", () => {
    const draft = copyDraft(table, "ja");
    expect(draft.nutrients).toEqual({ calories: "156", proteinG: "2.5", fatG: "0.3", carbG: "37.1", sugarG: "35.6", fiberG: "1.5", saltG: "" });
    expect(draft.baseUnit).toBe("g");
    expect(draft.basis).toEqual(EMPTY_DRAFT.basis);
    expect(draft.basis?.mode).toBe("per100");
  });

  it("takes the name and candidate labels in the UI language and copies every candidate in order", () => {
    expect(copyDraft(table, "ja").name).toBe("ごはん(精白米)");
    expect(copyDraft(table, "en").name).toBe("Cooked white rice");
    const servings = copyDraft(table, "en").servings;
    expect(servings.map(({ kind, label, quantity }) => ({ kind, label, quantity }))).toEqual([
      { kind: "serving", label: "1 bowl", quantity: "150" },
      { kind: "package", label: "おにぎり1個", quantity: "100.5" },
    ]);
    expect(new Set(servings.map((serving) => serving.key)).size).toBe(2);
  });

  it("is sent as a plain own-food create: no provenance, origin or source id in the body", () => {
    const body = toCreateBody(copyDraft(table, "ja"));
    expect(body).toEqual({
      name: "ごはん(精白米)",
      baseUnit: "g",
      calories: 156,
      proteinG: 2.5,
      fatG: 0.3,
      carbG: 37.1,
      sugarG: 35.6,
      fiberG: 1.5,
      saltG: null,
      servings: [
        { kind: "serving", label: "茶碗1杯", quantity: 150 },
        { kind: "package", label: "おにぎり1個", quantity: 100.5 },
      ],
    });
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

describe("the per-serving basis (FOOD-17)", () => {
  const chips: FoodDraft = {
    ...EMPTY_DRAFT,
    name: "ポテトチップス",
    nutrients: { calories: "336", proteinG: "2.8", fatG: "21.6", carbG: "32.4", sugarG: "", fiberG: "", saltG: "0.3" },
    basis: { mode: "serving", label: "1袋", quantity: "60", asServing: true },
  };

  it("starts per 100 and sends no basis then (the per-100 path is unchanged)", () => {
    expect(EMPTY_DRAFT.basis).toMatchObject({ mode: "per100" });
    expect(toCreateBody({ ...chips, basis: { ...chips.basis!, mode: "per100" } })).not.toHaveProperty("basis");
    // A draft stored before FOOD-17 has no basis at all.
    const old: FoodDraft = { ...chips };
    delete old.basis;
    expect(toCreateBody(old)).not.toHaveProperty("basis");
    expect(validateDraft(old)).toEqual({});
  });

  it("sends the label's values as typed with the basis; the server converts", () => {
    const body = toCreateBody({ ...chips, basis: { ...chips.basis!, label: " 1袋 " } });
    expect(body).toMatchObject({ calories: 336, proteinG: 2.8, fatG: 21.6, saltG: 0.3, sugarG: null, basis: { label: "1袋", quantity: 60, asServing: true } });
    expect(toCreateBody({ ...chips, basis: { ...chips.basis!, asServing: false } })).toMatchObject({ basis: { asServing: false } });
  });

  it("previews the saved kcal per 100 with the API's rounding, only when it can be computed", () => {
    expect(convertedCalories(chips)).toBe(560);
    expect(convertedCalories({ ...chips, nutrients: { ...chips.nutrients, calories: "100" }, basis: { ...chips.basis!, quantity: "30" } })).toBe(333.33);
    expect(convertedCalories({ ...chips, basis: { ...chips.basis!, quantity: "" } })).toBeNull();
    expect(convertedCalories({ ...chips, nutrients: { ...chips.nutrients, calories: "" } })).toBeNull();
    expect(convertedCalories({ ...chips, basis: { ...chips.basis!, mode: "per100" } })).toBeNull();
  });

  it("names the basis as a candidate only while it is chosen, valid and kept", () => {
    expect(activeBasis(chips)).toEqual({ label: "1袋", quantity: 60 });
    expect(activeBasis({ ...chips, basis: { ...chips.basis!, asServing: false } })).toBeNull();
    expect(activeBasis({ ...chips, basis: { ...chips.basis!, quantity: "0" } })).toBeNull();
    expect(activeBasis({ ...chips, basis: { ...chips.basis!, mode: "per100" } })).toBeNull();
  });

  it("requires the amount and the serving name, with the candidate rules", () => {
    expect(validateDraft({ ...chips, basis: { ...chips.basis!, quantity: "" } })).toEqual({ basis: { quantity: "required" } });
    expect(validateDraft({ ...chips, basis: { ...chips.basis!, label: " ", quantity: "0" } })).toEqual({ basis: { label: "required", quantity: "positive" } });
    expect(validateDraft({ ...chips, basis: { ...chips.basis!, label: "x".repeat(65), quantity: "1.0005" } })).toEqual({ basis: { label: "tooLong", quantity: "decimals" } });
  });

  it("counts the basis against the 12 candidates before sending, unless it was removed", () => {
    const twelve = Array.from({ length: 12 }, (_, index) => ({ key: `s${index}`, kind: "serving" as const, label: `${index + 1}個`, quantity: String(index + 1) }));
    expect(validateDraft({ ...chips, servings: twelve })).toEqual({ servingsLimit: true });
    expect(validateDraft({ ...chips, servings: twelve.slice(1) })).toEqual({});
    expect(validateDraft({ ...chips, servings: twelve, basis: { ...chips.basis!, asServing: false } })).toEqual({});
    expect(validateDraft({ ...chips, servings: twelve, basis: { ...chips.basis!, mode: "per100" } })).toEqual({});
  });

  it("checks the bounds on the converted values, not on the typed ones", () => {
    // 700 kcal per 60 g is 1166.67 per 100 g; 1500 kcal per 300 g is 500.
    expect(validateDraft({ ...chips, nutrients: { ...chips.nutrients, calories: "700" } })).toEqual({ calories: "tooLarge" });
    expect(validateDraft({ ...chips, nutrients: { ...chips.nutrients, calories: "1500" }, basis: { ...chips.basis!, quantity: "300" } })).toEqual({});
    expect(validateDraft({ ...chips, nutrients: { ...chips.nutrients, calories: "600", carbG: "60" } })).toEqual({});
    // ml: 200 g per 100 ml.
    const drink: FoodDraft = { ...chips, baseUnit: "ml", nutrients: { ...chips.nutrients, carbG: "120" }, basis: { ...chips.basis!, quantity: "60" } };
    expect(validateDraft(drink)).toEqual({});
    expect(validateDraft({ ...drink, nutrients: { ...drink.nutrients, carbG: "121" } })).toEqual({ carbG: "tooLarge" });
    // Typed values still must be numbers; decimals are rounded by the conversion, so they are free.
    expect(validateDraft({ ...chips, nutrients: { ...chips.nutrients, fatG: "abc", proteinG: "2.8888" } })).toEqual({ fatG: "invalid" });
    // Without a valid amount only the amount is reported.
    expect(validateDraft({ ...chips, nutrients: { ...chips.nutrients, calories: "5000" }, basis: { ...chips.basis!, quantity: "" } })).toEqual({ basis: { quantity: "required" } });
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
