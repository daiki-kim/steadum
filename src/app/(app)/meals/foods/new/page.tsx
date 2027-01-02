import { getTimeZone, getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { NewFoodScreen, newFoodContext } from "@/features/foods";
import { todayIn } from "@/shared/time";

export async function generateMetadata() {
  const t = await getTranslations("foods");
  return { title: `${t("newTitle")} | Steadum` };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * `/meals/foods/new`: create an own food (spec 7.1, 7.2). `?name=` starts the
 * name from a search that found nothing; `?date=&meal=` is the add it came
 * from (UX-3); `?copy=` a food to copy to the user's own (FOOD-18).
 */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(key, first);
  }
  // A day after today in the owner's time zone is no way back (no records can be added there).
  const { name, returnTo, copyOf } = newFoodContext(params, todayIn(await getTimeZone()));
  return <NewFoodScreen name={name} returnTo={returnTo} copyOf={copyOf} />;
}
