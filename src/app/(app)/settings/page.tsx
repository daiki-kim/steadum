import { getTimeZone, getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { SettingsScreen } from "@/features/settings/settings-screen";
import { devLoginEnabled, googleClientId } from "@/server/auth";
import { timeZoneChoices } from "@/shared/profile";
import { todayIn } from "@/shared/time";

export async function generateMetadata() {
  const t = await getTranslations("pages.settings");
  return { title: `${t("title")} | Steadum` };
}

/**
 * The zone list comes from the server's Intl, the same list the API checks
 * against. "Today" is evaluated in the request's time zone (the profile's), so
 * after a time zone change the refreshed route shows the new zone's date; the
 * screen then follows the browser's clock (GAP-8).
 */
export default async function SettingsPage() {
  await connection();
  const today = todayIn(await getTimeZone());
  return (
    <SettingsScreen
      timeZones={timeZoneChoices()}
      today={today}
      // Read per request, like the login screen (B-070): the withdrawal re-authenticates with them.
      googleClientId={googleClientId() ?? null}
      devLogin={devLoginEnabled()}
    />
  );
}
