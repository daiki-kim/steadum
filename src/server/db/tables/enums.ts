/**
 * Value sets for text columns. Each is enforced by a named CHECK constraint
 * in the table that uses it, and typed through drizzle's `text({ enum })`.
 */

export const LOCALES = ["ja", "en"] as const;
export type Locale = (typeof LOCALES)[number];

/** BMR calculation sex. NULL in the column means "not set" (spec 4.3). */
export const BMR_SEXES = ["male", "female"] as const;
export type BmrSex = (typeof BMR_SEXES)[number];

export const ACTIVITY_FACTOR_MIN = 1.2;
export const ACTIVITY_FACTOR_MAX = 1.9;

export const EXERCISE_CATEGORIES = ["chest", "back", "legs", "shoulders", "arms", "core", "cardio", "other"] as const;
export type ExerciseCategory = (typeof EXERCISE_CATEGORIES)[number];

export const EQUIPMENT = [
  "barbell",
  "dumbbell",
  "smith-machine",
  "machine",
  "cable",
  "kettlebell",
  "bodyweight",
  "other",
] as const;
export type Equipment = (typeof EQUIPMENT)[number];

export const RECORD_MODES = ["weighted", "bodyweight", "cardio"] as const;
export type RecordMode = (typeof RECORD_MODES)[number];

export const SIDE_MULTIPLIERS = [1, 2] as const;
export type SideMultiplier = (typeof SIDE_MULTIPLIERS)[number];

export const WORKOUT_SESSION_STATUSES = ["active", "completed"] as const;
export type WorkoutSessionStatus = (typeof WORKOUT_SESSION_STATUSES)[number];

export const SET_KINDS = ["warmup", "working"] as const;
export type SetKind = (typeof SET_KINDS)[number];

export const BASE_UNITS = ["g", "ml"] as const;
export type BaseUnit = (typeof BASE_UNITS)[number];

/** Common catalog grouping: general ingredients vs. commercial products (spec 7.1). */
export const FOOD_KINDS = ["ingredient", "product"] as const;
export type FoodKind = (typeof FOOD_KINDS)[number];

/** Conversion candidates (spec 7.3): whole package contents, or one serving. */
export const SERVING_KINDS = ["package", "serving"] as const;
export type ServingKind = (typeof SERVING_KINDS)[number];

/**
 * Where a food comes from (DESIGN-8 3.4): the MEXT Standard Tables, a recipe
 * dish computed from table foods, the typical label values of the first seed
 * (B-002), or the user. Only `user` is an own food.
 */
export const FOOD_ORIGINS = ["table", "recipe", "typical", "user"] as const;
export type FoodOrigin = (typeof FOOD_ORIGINS)[number];

/**
 * Where one nutrient value comes from (DESIGN-8 3.4): the table as printed,
 * computed in code from other values of the same food (sugar = carbohydrate
 * − fibre), a recipe dish's sum, the user, or a typical label value.
 */
export const NUTRIENT_SOURCES = ["table", "derived", "recipe", "user", "typical"] as const;
export type NutrientSource = (typeof NUTRIENT_SOURCES)[number];

/** Where a conversion candidate comes from: a reviewed estimate (common foods) or the user. */
export const SERVING_PROVENANCES = ["estimate", "user"] as const;
export type ServingProvenance = (typeof SERVING_PROVENANCES)[number];

/** A cited data source of common foods: a published food table, or Steadum's own additions. */
export const FOOD_SOURCE_KINDS = ["table", "steadum"] as const;
export type FoodSourceKind = (typeof FOOD_SOURCE_KINDS)[number];

/**
 * What a common food's search term is (DESIGN-8 3.5): its display name, the
 * table's name, a reading, a reviewed everyday alias, a 別名 from the table,
 * or its English name.
 */
export const FOOD_SEARCH_TERM_KINDS = ["name", "official", "reading", "alias", "official_alias", "en"] as const;
export type FoodSearchTermKind = (typeof FOOD_SEARCH_TERM_KINDS)[number];

export const MEALS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type Meal = (typeof MEALS)[number];

export const BODY_GOAL_STATUSES = ["active", "achieved", "cancelled"] as const;
export type BodyGoalStatus = (typeof BODY_GOAL_STATUSES)[number];

/** The seven nutrient columns, in display order (spec 7.2). */
export const NUTRIENTS = ["calories", "proteinG", "fatG", "carbG", "sugarG", "fiberG", "saltG"] as const;
export type Nutrient = (typeof NUTRIENTS)[number];
