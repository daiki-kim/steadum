/**
 * Pure logic of the Today screen (spec 5, B-042). No React here, so it is
 * unit-tested directly.
 */
import { MEALS, type FoodDay, type Meal } from "@/shared/nutrition";

export const TODAY_HREF = "/today";

export type MealStatus = { meal: Meal; count: number };

/**
 * Logging state of breakfast, lunch, dinner and snacks (spec 5.1): the four meals in their fixed order
 * with the number of logged foods; a meal the day does not list counts 0.
 */
export function mealStatuses(day: FoodDay): MealStatus[] {
  return MEALS.map((meal) => ({ meal, count: day.meals.find((section) => section.meal === meal)?.entries.length ?? 0 }));
}
