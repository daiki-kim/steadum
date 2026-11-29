import { getTimeZone, getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { MealDayScreen } from "@/features/meals";
import { todayIn } from "@/shared/time";

export async function generateMetadata() {
  const t = await getTranslations("meals");
  return { title: `${t("title")} | Steadum` };
}

/**
 * `/meals`: today in the owner's time zone (DESIGN.md Navigation and URLs: a
 * day screen without a date segment is the current day). The request's time
 * zone is the profile's (src/i18n/request.ts).
 */
export default async function Page() {
  await connection();
  const today = todayIn(await getTimeZone());
  return <MealDayScreen today={today} />;
}
