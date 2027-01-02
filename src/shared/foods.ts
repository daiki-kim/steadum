/**
 * Food catalog vocabulary shared by the API (`src/server/foods`) and the
 * screens (spec 7.1–7.3). Nothing here imports server code, so client
 * components can use it.
 *
 * Bounds: see legacy and B-020.
 */

/** Units a food's nutrients are given per 100 of (spec 7.2). Same values as the `foods.base_unit` CHECK. */
export const FOOD_BASE_UNITS = ["g", "ml"] as const;
export type FoodBaseUnit = (typeof FOOD_BASE_UNITS)[number];

/** Common-food grouping (general ingredient / commercial product). Same values as the `foods.kind` CHECK. */
export const FOOD_KINDS = ["ingredient", "product"] as const;
export type FoodKind = (typeof FOOD_KINDS)[number];

/** Conversion candidate kinds (package contents / one serving, spec 7.3). Same values as the `food_servings.kind` CHECK. */
export const SERVING_KINDS = ["package", "serving"] as const;
export type ServingKind = (typeof SERVING_KINDS)[number];

/** Where a food comes from (DESIGN-8 3.4). Same values as the `foods.origin` CHECK; only `user` is an own food. */
export const FOOD_ORIGINS = ["table", "recipe", "typical", "user"] as const;
export type FoodOrigin = (typeof FOOD_ORIGINS)[number];

/** Where one nutrient value comes from (DESIGN-8 3.4). Same values as the `foods.*_src` CHECKs. */
export const NUTRIENT_SOURCES = ["table", "derived", "recipe", "user", "typical"] as const;
export type NutrientSource = (typeof NUTRIENT_SOURCES)[number];

/** Where a conversion candidate comes from. Same values as the `food_servings.provenance` CHECK. */
export const SERVING_PROVENANCES = ["estimate", "user"] as const;
export type ServingProvenance = (typeof SERVING_PROVENANCES)[number];

/** The seven nutrients in display order (spec 7.2). */
export const NUTRIENT_KEYS = ["calories", "proteinG", "fatG", "carbG", "sugarG", "fiberG", "saltG"] as const;
export type NutrientKey = (typeof NUTRIENT_KEYS)[number];

/** Where each nutrient value comes from; `null` beside a missing value (and on entries logged before FOOD-15). */
export type NutrientSources = Record<NutrientKey, NutrientSource | null>;

/**
 * Sources resting on the MEXT tables (DESIGN-8 3.4, 3.7): the tables' own values, values computed from them
 * (糖質) and dishes computed from table foods. A value with one of these is cited wherever it is shown.
 */
const TABLE_BASED_SOURCES: readonly NutrientSource[] = ["table", "derived", "recipe"];

/**
 * Whether any of the `shown` values rests on the tables, so the source line must follow them (FOOD-15: the
 * line shows iff a table value is shown). A missing value has no source and cites nothing.
 */
export function citesTables(sources: NutrientSources, shown: readonly NutrientKey[] = NUTRIENT_KEYS): boolean {
  return shown.some((key) => {
    const source = sources[key];
    return source !== null && TABLE_BASED_SOURCES.includes(source);
  });
}

/** Required on a food the user creates (spec 7.2). */
export const REQUIRED_NUTRIENT_KEYS = ["calories", "proteinG", "fatG", "carbG"] as const satisfies readonly NutrientKey[];
/** Optional on a food the user creates: left out or `null` means "No data", never 0. */
export const OPTIONAL_NUTRIENT_KEYS = ["sugarG", "fiberG", "saltG"] as const satisfies readonly NutrientKey[];

/** Gram nutrients (everything but calories). */
export const GRAM_NUTRIENT_KEYS = ["proteinG", "fatG", "carbG", "sugarG", "fiberG", "saltG"] as const satisfies readonly NutrientKey[];

/** Nutrient values per 100 g / 100 ml. `null` = no data. */
export type Nutrients = Record<NutrientKey, number | null>;

/** Per 100 g/ml: pure fat is ~900 kcal, so more is an entry mistake (legacy). */
export const FOOD_CALORIES_MAX = 1000;

/**
 * Upper bound of a gram nutrient per 100 of the base unit: 100 g per 100 g,
 * 200 g per 100 ml (density 2.0, so honey and syrups fit; legacy).
 */
export const FOOD_GRAMS_MAX: Record<FoodBaseUnit, number> = { g: 100, ml: 200 };

/** Decimal places accepted (the column scales: kcal numeric(9,2), grams numeric(9,3)). */
export const CALORIES_DECIMALS = 2;
export const GRAMS_DECIMALS = 3;

export const FOOD_NAME_MAX = 120;
export const SERVING_LABEL_MAX = 64;
export const SERVINGS_PER_FOOD_MAX = 12;
/** A serving's quantity is > 0 and at most this, in the food's base unit, 3 decimals (numeric(10,3)). */
export const SERVING_QUANTITY_MAX = 100_000;
export const SERVING_QUANTITY_DECIMALS = 3;

/** `value` as an exact decimal `digits × 10^-scale` (what its shortest text says: 0.0015, 1e-7, 1.005). */
function exactDecimal(value: number): { digits: bigint; scale: number } {
  const [mantissa = "0", exponentText = "0"] = String(value).toLowerCase().split("e");
  const [whole = "0", fraction = ""] = mantissa.split(".");
  const scale = fraction.length - Number(exponentText);
  const digits = BigInt(whole + fraction);
  return scale >= 0 ? { digits, scale } : { digits: digits * 10n ** BigInt(-scale), scale: 0 };
}

/**
 * A value typed per `quantity` of the base unit (a label's "per serving",
 * DESIGN-8 3.3) as a value per 100, rounded half up to `places` decimals (the
 * column scales: CALORIES_DECIMALS, GRAMS_DECIMALS). The API converts with
 * this on create, and the form uses it for its preview and its bounds check,
 * so the preview is the value that gets saved.
 *
 * Exact decimal arithmetic on the numbers as written, rounded once: 0.125
 * rounds to 0.13 (not 0.12) and 0.0015 per 1 g is 0.15 (not 0.2).
 * `value` must be finite and ≥ 0, `quantity` finite and > 0, `places` a
 * non-negative integer; anything else is a RangeError (BigInt division
 * truncates toward zero, so a negative value would also round the wrong way).
 */
export function perHundred(value: number, quantity: number, places: number): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`perHundred: value must be finite and >= 0, got ${value}`);
  if (!Number.isFinite(quantity) || quantity <= 0) throw new RangeError(`perHundred: quantity must be finite and > 0, got ${quantity}`);
  if (!Number.isInteger(places) || places < 0) throw new RangeError(`perHundred: places must be a non-negative integer, got ${places}`);
  const v = exactDecimal(value);
  const q = exactDecimal(quantity);
  // value × 100 / quantity × 10^places = (v.digits × 100 × 10^places × 10^q.scale) / (q.digits × 10^v.scale)
  const numerator = v.digits * 100n * 10n ** BigInt(places + q.scale);
  const denominator = q.digits * 10n ** BigInt(v.scale);
  const rounded = (2n * numerator + denominator) / (2n * denominator);
  return Number(`${rounded}e-${places}`);
}

/** Longest search text (`GET /api/v1/foods?q=`). */
export const FOOD_SEARCH_MAX = 100;
/** Most foods one list response holds (`?limit=`, default this; DESIGN-8 3.5). */
export const FOOD_LIST_LIMIT_MAX = 50;

/**
 * A non-negative decimal typed by the user, or `null`. Full-width digits and
 * the full-width point are accepted (NFKC); signs, exponents and thousands
 * separators are not. Shared by the food and meal forms.
 */
export function parseAmount(text: string): number | null {
  const normalized = text.normalize("NFKC").trim();
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Whether `value` has at most `places` decimal places (`1e-7` and the like are refused). */
export function hasAtMostDecimals(value: number, places: number): boolean {
  return new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(String(value));
}

/** A conversion candidate as the API returns it, in the food's base unit. */
export type FoodServing = {
  id: string;
  kind: ServingKind;
  /** Display label (common catalog: Japanese). */
  label: string;
  /** English label of a common food's serving; `null` on the user's own. */
  labelEn: string | null;
  quantity: number;
  /** A reviewed estimate (every common food's, shown with 「約」) or the user's own (DESIGN-8 3.4, FOOD-14). */
  provenance: ServingProvenance;
};

/** One component of a recipe dish: the catalog food and its grams in one portion (FOOD-16). */
export type DishComponent = { foodId: string; name: string; nameEn: string | null; grams: number };

/** A food as `/api/v1/foods` returns it. Nutrients are per 100 of `baseUnit`. */
export type Food = Nutrients & {
  id: string;
  name: string;
  /** English name of a common food; `null` on the user's own. */
  nameEn: string | null;
  /** Common foods only; `null` on the user's own. */
  kind: FoodKind | null;
  /** Where the food comes from (DESIGN-8 3.4): the badges follow it. */
  origin: FoodOrigin;
  /** Where each value comes from (FOOD-15): the 算出 tag and the source lines follow it. */
  sources: NutrientSources;
  baseUnit: FoodBaseUnit;
  /** In display order. */
  servings: FoodServing[];
  /**
   * What a recipe dish is made of (FOOD-16), in recipe order: empty on every other food. Optional because a
   * food cached on the device before FOOD-16 has none.
   */
  components?: DishComponent[];
  /** A shared catalog food (read-only) rather than the user's own. */
  common: boolean;
  archived: boolean;
  version: number;
};

/** `GET /api/v1/foods`: `hasMore` is true when more foods matched than `limit` returned. */
export type FoodList = { items: Food[]; hasMore: boolean };
