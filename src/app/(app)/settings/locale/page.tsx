import { getTimeZone, getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { LocaleSettings } from "@/features/settings/locale-settings";
import { timeZoneChoices } from "@/shared/profile";
import { todayIn } from "@/shared/time";

export async function generateMetadata() {
  const t = await getTranslations("settings.categories");
  return { title: `${t("locale")} | Steadum` };
}

/**
 * The zone list comes from the server's Intl, the same list the API checks
 * against. "Today" is evaluated in the request's time zone (the profile's), so
 * after a time zone change the refreshed route shows the new zone's date; the
 * screen then follows the browser's clock (GAP-8).
 */
export default async function LocaleSettingsPage() {
  await connection();
  const today = todayIn(await getTimeZone());
  return <LocaleSettings timeZones={timeZoneChoices()} today={today} />;
}
