import { getTimeZone, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { resumeAddFromParams } from "@/features/foods";
import { MealDayScreen } from "@/features/meals";
import { isValidLocalDate, todayIn } from "@/shared/time";

export async function generateMetadata({ params }: { params: Promise<{ date: string }> }) {
  const t = await getTranslations("meals");
  const { date } = await params;
  return { title: isValidLocalDate(date) ? `${t("title")} ${date} | Steadum` : `${t("title")} | Steadum` };
}

/**
 * `/meals/YYYY-MM-DD`: that day's meals. Reload, back and forward come back
 * to the same day (DESIGN.md Navigation and URLs). A malformed or impossible
 * date is not found; a future one is shown with a link to today (spec 7.4).
 */
export default async function Page({ params, searchParams }: { params: Promise<{ date: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const { date } = await params;
  if (!isValidLocalDate(date)) notFound();
  const today = todayIn(await getTimeZone());
  // `?addFood=&meal=`: back from creating a food in "Add food", the add goes on (UX-3).
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) query.set(key, first);
  }
  return <MealDayScreen key={date} date={date} today={today} resume={resumeAddFromParams(query)} />;
}
