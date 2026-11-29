/**
 * The Today screen (spec 5, B-042): `/today`, the landing point after sign-in.
 * Composes the other features through their index exports only.
 */
export { mealStatuses, TODAY_HREF, type MealStatus } from "./model";
export { TodayScreen } from "./today-screen";
