import { getTranslations } from "next-intl/server";

import { nutrientFor, ProgressScreen } from "@/features/progress";
import { isProgressRange, type ProgressRange } from "@/shared/workouts/progress";

export async function generateMetadata() {
  const t = await getTranslations("pages.progress");
  return { title: `${t("title")} | Steadum` };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** The period shown first: a month of daily intake and weight (B-041). */
const DEFAULT_RANGE: ProgressRange = "30d";

/**
 * `/progress?range=&nutrient=` (spec 3.3 Progress, B-041). The period of the trends
 * and the nutrient shown come from the URL so a reload keeps them; unknown
 * values fall back to 30 days and calories.
 */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const range = first(query.range);
  return <ProgressScreen initialRange={isProgressRange(range) ? range : DEFAULT_RANGE} initialNutrient={nutrientFor(first(query.nutrient))} />;
}
