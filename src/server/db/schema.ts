// Drizzle schema: the single import point for tables and row types.
// drizzle-kit generates db/migrations from this file (drizzle.config.ts).
// Tables live in ./tables/<domain>.ts.
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";

import { allowedAccounts, invites } from "./tables/access";
import { bodyGoals, bodyRecords } from "./tables/body";
import {
  customMenuItems,
  customMenus,
  dishComponents,
  foodEntries,
  foodSearchTerms,
  foodServings,
  foodSources,
  foods,
  nutritionTargets,
} from "./tables/meals";
import { newsItems, newsReadStates } from "./tables/news";
import { onboardingStates } from "./tables/onboarding";
import { authSessions, idempotencyRecords, profiles, users } from "./tables/users";
import {
  exercises,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplates,
} from "./tables/workouts";

export * from "./tables/enums";
export {
  allowedAccounts,
  authSessions,
  bodyGoals,
  bodyRecords,
  customMenuItems,
  customMenus,
  dishComponents,
  exercises,
  foodEntries,
  foodSearchTerms,
  foodServings,
  foodSources,
  foods,
  idempotencyRecords,
  invites,
  newsItems,
  newsReadStates,
  nutritionTargets,
  onboardingStates,
  profiles,
  users,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplates,
};

/**
 * Every table with an `owner_id` column. Withdrawal (B-051) relies on all of
 * them cascading from `users`, and the export (B-050) must account for each
 * one: either it is exported, or it is listed in `exportExcludedTables` with
 * a reason. In `exercises`, `foods` and `food_servings`, rows with
 * `owner_id IS NULL` are the shared catalog and belong to no one.
 * tests/integration/db/schema-structure.test.ts fails if a table with
 * `owner_id` is missing here.
 */
export const ownedTables = [
  authSessions,
  allowedAccounts,
  profiles,
  onboardingStates,
  idempotencyRecords,
  exercises,
  workoutTemplates,
  workoutTemplateExercises,
  workoutSessions,
  workoutSessionExercises,
  workoutSets,
  foods,
  foodServings,
  foodEntries,
  customMenus,
  customMenuItems,
  nutritionTargets,
  bodyRecords,
  bodyGoals,
  newsReadStates,
] as const;

export type OwnedTable = (typeof ownedTables)[number];

/**
 * Owned tables that the data export (spec 12.2) deliberately leaves out.
 * B-050 checks: every table in `ownedTables` is exported or listed here.
 */
export const exportExcludedTables: readonly { table: OwnedTable; reason: string }[] = [
  {
    table: authSessions,
    reason: "Login session token hashes are credentials, not user data; exporting them would only leak secrets.",
  },
  {
    table: idempotencyRecords,
    reason: "Internal replay records of API responses for retried requests; they duplicate exported data and expire.",
  },
  {
    table: allowedAccounts,
    reason: "Access control for sign-in (the allowlist entry); its address is the account's, already exported as account.email.",
  },
];

export type User = InferSelectModel<typeof users>;
export type Invite = InferSelectModel<typeof invites>;
export type AllowedAccount = InferSelectModel<typeof allowedAccounts>;
export type NewUser = InferInsertModel<typeof users>;
export type AuthSession = InferSelectModel<typeof authSessions>;
export type NewAuthSession = InferInsertModel<typeof authSessions>;
export type Profile = InferSelectModel<typeof profiles>;
export type OnboardingState = InferSelectModel<typeof onboardingStates>;
export type NewProfile = InferInsertModel<typeof profiles>;
export type IdempotencyRecord = InferSelectModel<typeof idempotencyRecords>;
export type NewIdempotencyRecord = InferInsertModel<typeof idempotencyRecords>;
export type Exercise = InferSelectModel<typeof exercises>;
export type NewExercise = InferInsertModel<typeof exercises>;
export type WorkoutTemplate = InferSelectModel<typeof workoutTemplates>;
export type NewWorkoutTemplate = InferInsertModel<typeof workoutTemplates>;
export type WorkoutTemplateExercise = InferSelectModel<typeof workoutTemplateExercises>;
export type NewWorkoutTemplateExercise = InferInsertModel<typeof workoutTemplateExercises>;
export type WorkoutSession = InferSelectModel<typeof workoutSessions>;
export type NewWorkoutSession = InferInsertModel<typeof workoutSessions>;
export type WorkoutSessionExercise = InferSelectModel<typeof workoutSessionExercises>;
export type NewWorkoutSessionExercise = InferInsertModel<typeof workoutSessionExercises>;
export type WorkoutSet = InferSelectModel<typeof workoutSets>;
export type NewWorkoutSet = InferInsertModel<typeof workoutSets>;
export type Food = InferSelectModel<typeof foods>;
export type NewFood = InferInsertModel<typeof foods>;
export type FoodServing = InferSelectModel<typeof foodServings>;
export type NewFoodServing = InferInsertModel<typeof foodServings>;
export type FoodEntry = InferSelectModel<typeof foodEntries>;
export type NewFoodEntry = InferInsertModel<typeof foodEntries>;
export type CustomMenu = InferSelectModel<typeof customMenus>;
export type NewCustomMenu = InferInsertModel<typeof customMenus>;
export type CustomMenuItem = InferSelectModel<typeof customMenuItems>;
export type NewCustomMenuItem = InferInsertModel<typeof customMenuItems>;
export type NutritionTarget = InferSelectModel<typeof nutritionTargets>;
export type NewNutritionTarget = InferInsertModel<typeof nutritionTargets>;
export type BodyRecord = InferSelectModel<typeof bodyRecords>;
export type NewBodyRecord = InferInsertModel<typeof bodyRecords>;
export type BodyGoal = InferSelectModel<typeof bodyGoals>;
export type NewBodyGoal = InferInsertModel<typeof bodyGoals>;
export type NewsItem = InferSelectModel<typeof newsItems>;
export type NewsReadState = InferSelectModel<typeof newsReadStates>;
