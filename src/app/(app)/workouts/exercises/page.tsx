import { getTranslations } from "next-intl/server";

import { ExerciseCatalogScreen, filtersFromSearchParams } from "@/features/exercises";

export async function generateMetadata() {
  const t = await getTranslations("exercises");
  return { title: `${t("title")} | Steadum` };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** `/workouts/exercises` (spec 6.1). The filters come from the URL query so a reload keeps them. */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(key, first);
  }
  return <ExerciseCatalogScreen initialFilters={filtersFromSearchParams(params)} />;
}
