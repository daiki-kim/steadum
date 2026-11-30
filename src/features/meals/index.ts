/**
 * Meals screens (spec 7.3–7.7, B-022): `/meals` and `/meals/[date]` (one
 * day's records, totals and target, add / correct / delete) and
 * `/meals/targets` (daily nutrition targets and their history). The area's own
 * navigation (UX-10) is `./area`, a barrel of its own.
 *
 * Custom menus (B-023) expand into a day through `ENTRY_INVALIDATES` /
 * `foodDayKey` (invalidate after logging) and link to `mealsHref(date)`. The
 * day screen opens B-023's `MenuAdder` in a dialog ("Add from a menu", B-025)
 * and lists unsent expansions (`menu-expand:` slots) like its own adds.
 *
 * `DaySummary` (the day's calories / PFC progress and the intake-only
 * nutrients, with "Known values only") is shown on the Today screen too (B-042),
 * with `usePendingExpansions` / `PendingExpansionRow` for its unsent menu adds.
 */
export { MealDayScreen } from "./day-screen";
export { DaySummary } from "./day-summary";
export { PendingExpansionRow, usePendingExpansions, type PendingExpansion } from "./menu-add";
export { dayNavigation, mealsHref, MEALS_HREF, TARGETS_HREF } from "./model";
export { ENTRY_INVALIDATES, FOOD_DAYS_KEY, foodDayKey, useFoodDay } from "./queries";
export { NutritionTargetsScreen } from "./targets-screen";
