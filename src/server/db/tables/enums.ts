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

export const MEALS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type Meal = (typeof MEALS)[number];

export const BODY_GOAL_STATUSES = ["active", "achieved", "cancelled"] as const;
export type BodyGoalStatus = (typeof BODY_GOAL_STATUSES)[number];

/** The seven nutrient columns, in display order (spec 7.2). */
export const NUTRIENTS = ["calories", "proteinG", "fatG", "carbG", "sugarG", "fiberG", "saltG"] as const;
export type Nutrient = (typeof NUTRIENTS)[number];
