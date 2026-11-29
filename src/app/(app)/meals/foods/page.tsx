import { getTranslations } from "next-intl/server";

import { FoodCatalogScreen, filtersFromSearchParams } from "@/features/foods";

export async function generateMetadata() {
  const t = await getTranslations("foods");
  return { title: `${t("title")} | Steadum` };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** `/meals/foods` (spec 7.1). The search comes from the URL query so a reload keeps it. */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(key, first);
  }
  return <FoodCatalogScreen initialFilters={filtersFromSearchParams(params)} />;
}
