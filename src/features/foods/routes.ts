import { FOOD_NAME_MAX } from "@/shared/foods";
import { MEALS, type Meal } from "@/shared/nutrition";
import { compareDate, isValidLocalDate } from "@/shared/time/local-date";

/**
 * URLs of the food catalog screens, under the Meals area (DESIGN.md: the five
 * areas own their URLs; the navigation stays on Meals). A plain module, so
 * server components can import the strings.
 */
export const FOODS_HREF = "/meals/foods";
export const NEW_FOOD_HREF = `${FOODS_HREF}/new`;
export const foodHref = (id: string) => `${FOODS_HREF}/${encodeURIComponent(id)}`;

/** The add on a day's meal that led to creating a food (UX-3): where to go on after creating it. */
export type ReturnToAdd = { date: string; meal: Meal };

/**
 * A search text as a food name (UX-3): runs of spaces (full-width ones
 * included) become one, the ends are trimmed, and it is cut to the name's
 * maximum length.
 */
export function tidyFoodName(text: string): string {
  return text.replace(/\s+/gu, " ").trim().slice(0, FOOD_NAME_MAX);
}

/** The query key of the food a new one is copied from (FOOD-18). */
const COPY_OF = "copy";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isMeal = (value: string | null): value is Meal => value !== null && (MEALS as readonly string[]).includes(value);

/**
 * `/meals/foods/new`, with the search text that found nothing as the name
 * (`?name=`) and, from "Add food", the day and meal to go back to
 * (`?date=&meal=`). `copyOf` (`?copy=`) is a food whose values the form
 * starts from ("Copy to my foods", FOOD-18). The hand-over is in the URL so a
 * reload keeps it.
 */
export function newFoodHref(options: { name?: string; returnTo?: ReturnToAdd | null; copyOf?: string } = {}): string {
  const params = new URLSearchParams();
  if (options.copyOf) params.set(COPY_OF, options.copyOf);
  const name = tidyFoodName(options.name ?? "");
  if (name) params.set("name", name);
  if (options.returnTo) {
    params.set("date", options.returnTo.date);
    params.set("meal", options.returnTo.meal);
  }
  const query = params.toString();
  return query ? `${NEW_FOOD_HREF}?${query}` : NEW_FOOD_HREF;
}

/**
 * What `newFoodHref` handed over, read back from the URL. A malformed day or
 * meal, or a day after `today` (nothing can be logged there, spec 7.4), is no return.
 */
export function newFoodContext(params: Pick<URLSearchParams, "get">, today: string): { name: string; returnTo: ReturnToAdd | null; copyOf: string | null } {
  const date = params.get("date");
  const meal = params.get("meal");
  const copyOf = params.get(COPY_OF);
  return {
    copyOf: copyOf !== null && UUID.test(copyOf) ? copyOf : null,
    name: tidyFoodName(params.get("name") ?? ""),
    returnTo: date !== null && isValidLocalDate(date) && compareDate(date, today) <= 0 && isMeal(meal) ? { date, meal } : null,
  };
}

/** The query keys of the day screen that reopen "Add food" on a food (after creating it, UX-3). */
const RESUME_FOOD = "addFood";
const RESUME_MEAL = "meal";

/** The day of `returnTo`, asked to open "Add food" for its meal on the amount step of `foodId`. */
export function resumeAddHref(returnTo: ReturnToAdd, foodId: string): string {
  const params = new URLSearchParams({ [RESUME_FOOD]: foodId, [RESUME_MEAL]: returnTo.meal });
  return `/meals/${returnTo.date}?${params.toString()}`;
}

/** What `resumeAddHref` asks of the day screen, or `null`. */
export function resumeAddFromParams(params: Pick<URLSearchParams, "get">): { foodId: string; meal: Meal } | null {
  const foodId = params.get(RESUME_FOOD);
  const meal = params.get(RESUME_MEAL);
  return foodId !== null && UUID.test(foodId) && isMeal(meal) ? { foodId, meal } : null;
}

/** The day screen's URL without the hand-over of `resumeAddHref` (once used, a reload must not reopen it). */
export function withoutResumeAdd(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(RESUME_FOOD);
  params.delete(RESUME_MEAL);
  const query = params.toString();
  return query ? `?${query}` : "";
}
