import { getTimeZone, getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { WorkoutDayScreen } from "@/features/workouts/session";
import { todayIn } from "@/shared/time";

export async function generateMetadata() {
  const t = await getTranslations("pages.workouts");
  return { title: `${t("title")} | Steadum` };
}

/**
 * `/workouts`: today's sessions in the user's time zone, and starting or
 * resuming one (spec 6.4). The server's "today" is only the first render; the
 * screen follows the browser's clock past midnight (B-014).
 */
export default async function Page() {
  await connection();
  return <WorkoutDayScreen today={todayIn(await getTimeZone())} />;
}
