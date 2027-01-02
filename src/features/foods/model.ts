/**
 * Pure logic of the food catalog screens (spec 7.1–7.3): display names, the
 * list request and its URL form, amount parsing, the per-quantity nutrient
 * preview, and the create/edit form's draft, validation and request bodies.
 * No React here, so it is unit-tested directly (model.test.ts).
 */
import {
  CALORIES_DECIMALS,
  FOOD_CALORIES_MAX,
  FOOD_GRAMS_MAX,
  FOOD_NAME_MAX,
  FOOD_SEARCH_MAX,
  GRAMS_DECIMALS,
  hasAtMostDecimals,
  NUTRIENT_KEYS,
  parseAmount,
  perHundred,
  OPTIONAL_NUTRIENT_KEYS,
  REQUIRED_NUTRIENT_KEYS,
  SERVING_LABEL_MAX,
  SERVING_QUANTITY_DECIMALS,
  SERVING_QUANTITY_MAX,
  SERVINGS_PER_FOOD_MAX,
  type Food,
  type FoodBaseUnit,
  type FoodServing,
  type NutrientKey,
  type Nutrients,
  type ServingKind,
} from "@/shared/foods";

export type { Food, FoodServing };
export { parseAmount };

export const FOODS_API = "/api/v1/foods";

/** The name to show: a common food's English name in English, otherwise the stored name. */
export function foodName(food: Pick<Food, "name" | "nameEn">, locale: string): string {
  return locale === "en" && food.nameEn ? food.nameEn : food.name;
}

/** A conversion candidate's label in the UI language (common foods carry both). */
export function servingLabel(serving: Pick<FoodServing, "label" | "labelEn">, locale: string): string {
  return locale === "en" && serving.labelEn ? serving.labelEn : serving.label;
}

export type FoodFilters = {
  /** Matched by the API against both names. */
  query: string;
  /** Also list archived own foods. */
  archived: boolean;
};

export const NO_FILTERS: FoodFilters = { query: "", archived: false };

/** Filters from the catalog URL (`?q=&archived=1`); unknown values are ignored. */
export function filtersFromSearchParams(params: Pick<URLSearchParams, "get">): FoodFilters {
  return { query: params.get("q") ?? "", archived: params.get("archived") === "1" };
}

export function filtersToSearchParams(filters: FoodFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.query !== "") params.set("q", filters.query);
  if (filters.archived) params.set("archived", "1");
  return params;
}

/** `GET /api/v1/foods` for `filters`: the trimmed text, clipped to what the API accepts. */
export function listPath(filters: FoodFilters): string {
  const params = new URLSearchParams();
  const query = filters.query.trim().slice(0, FOOD_SEARCH_MAX);
  if (query !== "") params.set("q", query);
  if (filters.archived) params.set("includeArchived", "true");
  const search = params.toString();
  return search ? `${FOODS_API}?${search}` : FOODS_API;
}


/**
 * A nutrient value for display in the UI language, or `null` when there is no
 * data (the caller shows "No data"). Intake values are shown to whole kcal
 * and 0.1 g; `exact` shows a stored per-100 value to its stored precision.
 */
export function formatNutrient(value: number | null, key: NutrientKey, locale: string, options: { exact?: boolean } = {}): string | null {
  if (value === null) return null;
  const digits = options.exact ? (key === "calories" ? CALORIES_DECIMALS : GRAMS_DECIMALS) : key === "calories" ? 0 : 1;
  return new Intl.NumberFormat(locale === "en" ? "en-US" : "ja-JP", { maximumFractionDigits: digits }).format(value);
}

export type AmountError = "required" | "invalid" | "positive" | "max" | "decimals";

/** An intake or candidate quantity in g/ml: above 0, at most 100000, 3 decimals. */
export function quantityError(text: string): AmountError | null {
  if (text.trim() === "") return "required";
  const value = parseAmount(text);
  if (value === null) return "invalid";
  if (value <= 0) return "positive";
  if (value > SERVING_QUANTITY_MAX) return "max";
  if (!hasAtMostDecimals(value, SERVING_QUANTITY_DECIMALS)) return "decimals";
  return null;
}

/** A conversion candidate in the create form. `key` tells rows apart while they are unsaved. */
export type ServingDraft = { key: string; kind: ServingKind; label: string; quantity: string };

/**
 * What the label's values are given per (FOOD-17, create only): per 100 of
 * the base unit, or per `quantity` of it (a serving, a bag, a bottle), named
 * `label`. `asServing` is false once the user removed the basis from the
 * candidates.
 */
export type BasisDraft = { mode: "per100" | "serving"; label: string; quantity: string; asServing: boolean };

export const PER_100_BASIS: BasisDraft = { mode: "per100", label: "", quantity: "", asServing: true };

/**
 * What the create/edit form holds: text as typed. `servings` and `basis` are
 * used by the create form only; an existing food's candidates are changed one
 * by one. `basis` is missing on a draft stored before FOOD-17 (per 100).
 */
export type FoodDraft = {
  name: string;
  baseUnit: FoodBaseUnit;
  nutrients: Record<NutrientKey, string>;
  servings: ServingDraft[];
  basis?: BasisDraft;
};

const EMPTY_NUTRIENTS = Object.fromEntries(NUTRIENT_KEYS.map((key) => [key, ""])) as Record<NutrientKey, string>;

export const EMPTY_DRAFT: FoodDraft = { name: "", baseUnit: "g", nutrients: EMPTY_NUTRIENTS, servings: [], basis: PER_100_BASIS };

export const EMPTY_SERVING: Omit<ServingDraft, "key"> = { kind: "serving", label: "", quantity: "" };

export function draftFromFood(food: Food): FoodDraft {
  const nutrients = {} as Record<NutrientKey, string>;
  for (const key of NUTRIENT_KEYS) nutrients[key] = food[key] === null ? "" : String(food[key]);
  return { name: food.name, baseUnit: food.baseUnit, nutrients, servings: [] };
}

/**
 * The create form's draft for a copy of `food` as the user's own (FOOD-18):
 * the name and candidate labels in the UI language, every value per 100 as
 * the food's page shows it (a derived one included, no data kept empty) and
 * its candidates in order. The create request carries no provenance, so
 * every value saved is the user's.
 */
export function copyDraft(food: Food, locale: string): FoodDraft {
  return {
    ...draftFromFood(food),
    name: foodName(food, locale),
    servings: food.servings.map((serving) => ({ key: `copy-${serving.id}`, kind: serving.kind, label: servingLabel(serving, locale), quantity: String(serving.quantity) })),
    basis: PER_100_BASIS,
  };
}

export type NameError = "required" | "tooLong";
export type ServingErrors = Partial<{ label: NameError; quantity: AmountError }>;
/** `tooLarge`: a per-serving value that is past the per-100 bound once converted (FOOD-17). */
export type NutrientError = AmountError | "tooLarge";
export type DraftErrors = Partial<Record<NutrientKey, NutrientError>> & {
  name?: NameError;
  /** The per-serving basis would be a 13th candidate (FOOD-17): remove it or another candidate. */
  servingsLimit?: true;
  /** The per-serving basis' name and amount. */
  basis?: Partial<{ label: NameError; quantity: AmountError }>;
  /** By `ServingDraft.key`. */
  servings?: Record<string, ServingErrors>;
};

const REQUIRED: ReadonlySet<NutrientKey> = new Set(REQUIRED_NUTRIENT_KEYS);

function nutrientError(key: NutrientKey, text: string, unit: FoodBaseUnit, perQuantity: number | null): NutrientError | null {
  if (text.trim() === "") return REQUIRED.has(key) ? "required" : null;
  const value = parseAmount(text);
  if (value === null) return "invalid";
  const isCalories = key === "calories";
  if (perQuantity !== null) {
    // Typed per serving: the bound applies to what gets saved (the API's rounding); decimals are rounded away.
    return perHundred(value, perQuantity, nutrientDecimals(key)) > nutrientMax(key, unit) ? "tooLarge" : null;
  }
  if (value > (isCalories ? FOOD_CALORIES_MAX : FOOD_GRAMS_MAX[unit])) return "max";
  if (!hasAtMostDecimals(value, isCalories ? CALORIES_DECIMALS : GRAMS_DECIMALS)) return "decimals";
  return null;
}

/** The upper bound of a nutrient per 100 of `unit`, for error messages. */
export function nutrientMax(key: NutrientKey, unit: FoodBaseUnit): number {
  return key === "calories" ? FOOD_CALORIES_MAX : FOOD_GRAMS_MAX[unit];
}

export function nutrientDecimals(key: NutrientKey): number {
  return key === "calories" ? CALORIES_DECIMALS : GRAMS_DECIMALS;
}

export function validateServing(serving: ServingDraft): ServingErrors {
  const errors: ServingErrors = {};
  const label = serving.label.trim();
  if (label === "") errors.label = "required";
  else if (label.length > SERVING_LABEL_MAX) errors.label = "tooLong";
  const quantity = quantityError(serving.quantity);
  if (quantity) errors.quantity = quantity;
  return errors;
}

/** Whether the draft's values are typed per serving (FOOD-17). */
export function isPerServing(draft: FoodDraft): boolean {
  return draft.basis?.mode === "serving";
}

/** The basis amount when the values are typed per serving and it is valid, else `null`. */
function basisQuantity(draft: FoodDraft): number | null {
  if (!draft.basis || draft.basis.mode !== "serving" || quantityError(draft.basis.quantity) !== null) return null;
  return parseAmount(draft.basis.quantity);
}

/** The basis as it will become the first candidate: chosen, valid and not removed; else `null`. */
export function activeBasis(draft: FoodDraft): { label: string; quantity: number } | null {
  const quantity = basisQuantity(draft);
  const label = draft.basis?.label.trim() ?? "";
  if (quantity === null || !draft.basis!.asServing || label === "" || label.length > SERVING_LABEL_MAX) return null;
  return { label, quantity };
}

/** The kcal per 100 that saving would store for per-serving values (the preview line), or `null`. */
export function convertedCalories(draft: FoodDraft): number | null {
  const quantity = basisQuantity(draft);
  const calories = parseAmount(draft.nutrients.calories);
  return quantity === null || calories === null ? null : perHundred(calories, quantity, CALORIES_DECIMALS);
}

/** The same rules as the API (src/server/foods/schema.ts), checked before sending. */
export function validateDraft(draft: FoodDraft): DraftErrors {
  const errors: DraftErrors = {};
  const name = draft.name.trim();
  if (name === "") errors.name = "required";
  else if (name.length > FOOD_NAME_MAX) errors.name = "tooLong";
  const perServing = isPerServing(draft);
  if (perServing) {
    const basis: NonNullable<DraftErrors["basis"]> = {};
    const label = draft.basis!.label.trim();
    if (label === "") basis.label = "required";
    else if (label.length > SERVING_LABEL_MAX) basis.label = "tooLong";
    const quantity = quantityError(draft.basis!.quantity);
    if (quantity) basis.quantity = quantity;
    if (Object.keys(basis).length > 0) errors.basis = basis;
    // The basis is saved as a candidate too (unless removed), so it counts against the limit like the API.
    if (draft.basis!.asServing && draft.servings.length + 1 > SERVINGS_PER_FOOD_MAX) errors.servingsLimit = true;
  }
  const quantity = basisQuantity(draft);
  for (const key of NUTRIENT_KEYS) {
    // Per serving without a valid amount, the values cannot be checked yet: the amount's error says what to do.
    if (perServing && quantity === null && draft.nutrients[key].trim() !== "") continue;
    const error = nutrientError(key, draft.nutrients[key], draft.baseUnit, perServing ? quantity : null);
    if (error) errors[key] = error;
  }
  for (const serving of draft.servings) {
    const servingErrors = validateServing(serving);
    if (Object.keys(servingErrors).length > 0) errors.servings = { ...errors.servings, [serving.key]: servingErrors };
  }
  return errors;
}

/** Nutrient values to send: required ones as numbers, an empty optional one as `null` (no data, clears it). */
function nutrientValues(draft: FoodDraft): Nutrients {
  const values = {} as Nutrients;
  for (const key of REQUIRED_NUTRIENT_KEYS) values[key] = parseAmount(draft.nutrients[key]);
  for (const key of OPTIONAL_NUTRIENT_KEYS) values[key] = draft.nutrients[key].trim() === "" ? null : parseAmount(draft.nutrients[key]);
  return values;
}

export function servingBody(serving: ServingDraft): { kind: ServingKind; label: string; quantity: number } {
  return { kind: serving.kind, label: serving.label.trim(), quantity: parseAmount(serving.quantity) ?? 0 };
}

/** `POST /api/v1/foods`. Call after `validateDraft` found nothing. */
export function toCreateBody(draft: FoodDraft) {
  const body = { name: draft.name.trim(), baseUnit: draft.baseUnit, ...nutrientValues(draft), servings: draft.servings.map(servingBody) };
  if (!isPerServing(draft)) return body;
  // Values as printed per serving; the API converts them to per 100 (FOOD-17).
  const basis = { label: draft.basis!.label.trim(), quantity: parseAmount(draft.basis!.quantity) ?? 0, asServing: draft.basis!.asServing };
  return { ...body, basis };
}

/**
 * `PATCH /api/v1/foods/[id]` with the whole form and the version it is based
 * on. Every nutrient is sent, so emptying an optional one clears it (`null`)
 * rather than keeping the old value. The base unit is not sent: it never
 * changes (legacy decision).
 */
export function toUpdateBody(draft: FoodDraft, food: Pick<Food, "version">) {
  return { version: food.version, name: draft.name.trim(), ...nutrientValues(draft) };
}

/** `ids` with `id` moved one place up (-1) or down (+1); `null` when it cannot move. */
export function moveId(ids: readonly string[], id: string, delta: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}
