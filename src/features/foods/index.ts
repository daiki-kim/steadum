/**
 * Food catalog (spec 7.1–7.3, B-020U). Screens for `/meals/foods/**` and the
 * parts the meals screen (B-022) reuses:
 *
 * - `FoodPicker` — search a live food, pick a conversion candidate or type
 *   g/ml, preview the seven nutrients for that amount, and hand it over as
 *   `onPick({ food, quantity })` (quantity in the food's g/ml, the body of
 *   `POST /api/v1/food-entries`). It renders no `<form>`, so it may sit in the
 *   caller's form; put it in a `Dialog`, pass `busy` while saving the pick,
 *   and `initial` (+ `lockFood`) to correct a record's amount.
 * - `FoodBrowser` — the same search list with caller-owned filters and row action.
 * - `NutrientList` / `NutrientValue` — nutrient display with "No data" for missing values and 「算出」
 *   under a derived one (pass `sources`).
 * - `TableSource` — the tables' citation line; show it iff `citesTables` (`src/shared/foods.ts`) holds
 *   for the values on screen.
 * - `useFoodSearch` / `useFood` — the cached reads; invalidate `FOODS_KEY` after changes.
 * - `foodName`, `servingLabel`, `formatNutrient` — display helpers (the amount
 *   arithmetic is `scaleNutrients` of `src/shared/nutrition.ts`).
 */
export { FoodBrowser, FoodPicker, type FoodBrowserProps, type FoodPick, type FoodPickerProps, type FoodRowAction } from "./food-browser";
export { FoodForm, type FoodFormProps } from "./food-form";
export { filtersFromSearchParams, foodName, formatNutrient, NO_FILTERS, servingLabel, type Food, type FoodFilters, type FoodServing } from "./model";
export { FoodBadges, NutrientList, NutrientValue, TableSource } from "./parts";
export { FOODS_KEY, useFood, useFoodSearch } from "./queries";
export { foodHref, FOODS_HREF, NEW_FOOD_HREF, newFoodContext, newFoodHref, resumeAddFromParams, withoutResumeAdd, type ReturnToAdd } from "./routes";
export { FoodCatalogScreen, FoodDetailScreen, NewFoodScreen } from "./screens";
export { ServingsEditor } from "./servings-editor";
