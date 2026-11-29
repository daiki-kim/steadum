import { getTimeZone, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { WorkoutDayScreen } from "@/features/workouts/session";
import { isValidLocalDate, todayIn } from "@/shared/time";

export async function generateMetadata() {
  const t = await getTranslations("pages.workouts");
  return { title: `${t("title")} | Steadum` };
}

/**
 * `/workouts/YYYY-MM-DD` (DESIGN.md: a day's records carry the day in the URL;
 * heatmap cells link here): that day's sessions, each opening the session
 * screen to view, correct or delete it. Anything but a real date is a 404.
 */
export default async function Page({ params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;
  if (!isValidLocalDate(date)) notFound();
  await connection();
  return <WorkoutDayScreen date={date} today={todayIn(await getTimeZone())} />;
}
