/** Query values of `/progress` (a plain module, so the server page can read them). */
import { TREND_NUTRIENTS, type TrendNutrient } from "@/shared/nutrition-trend";

/** The nutrient of `?nutrient=`, or calories. */
export function nutrientFor(value: string | null | undefined): TrendNutrient {
  return (TREND_NUTRIENTS as readonly string[]).includes(value ?? "") ? (value as TrendNutrient) : "calories";
}
