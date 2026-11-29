import { getTimeZone, getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { TodayScreen } from "@/features/today";
import { todayIn } from "@/shared/time";

export async function generateMetadata() {
  const t = await getTranslations("pages.today");
  return { title: `${t("title")} | Steadum` };
}

/**
 * `/today` (spec 5): the landing point after sign-in. The server's "today" (the
 * profile's time zone) is only the first render; the screen follows the
 * browser's clock past midnight (B-014's `useToday`).
 */
export default async function Page() {
  await connection();
  return <TodayScreen today={todayIn(await getTimeZone())} />;
}
