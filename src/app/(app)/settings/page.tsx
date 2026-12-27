import { getTimeZone, getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { AdminEntry } from "@/features/admin/admin-entry";
import { OnboardingReplay } from "@/features/onboarding";
import { SettingsScreen } from "@/features/settings/settings-screen";
import { devLoginEnabled, getPageSession, googleClientId, isAdminEmail } from "@/server/auth";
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
  // The 管理 entry is rendered here, on the server, for the admin only (spec 4.4, 12.1): no one else's
  // page, payload or script carries it (it is imported from its file, not the feature's index).
  const session = await getPageSession();
  const admin = session.state === "active" && isAdminEmail(session.email);
  return (
    <SettingsScreen
      timeZones={timeZoneChoices()}
      today={today}
      // Read per request, like the login screen (B-070): the withdrawal re-authenticates with them.
      googleClientId={googleClientId() ?? null}
      devLogin={devLoginEnabled()}
      adminEntry={admin ? <AdminEntry /> : null}
      onboardingEntry={<OnboardingReplay />}
    />
  );
}
