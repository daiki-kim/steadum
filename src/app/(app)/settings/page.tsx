import { getTranslations } from "next-intl/server";

import { AdminRow } from "@/features/admin/admin-entry";
import { SettingsIndex } from "@/features/settings/settings-index";
import { getPageSession, isAdminEmail } from "@/server/auth";

export async function generateMetadata() {
  const t = await getTranslations("pages.settings");
  return { title: `${t("title")} | Steadum` };
}

/** `/settings` (DESIGN-6): the list of categories, each its own page under `/settings/<slug>`. */
export default async function SettingsPage() {
  // The 管理 row is rendered here, on the server, for the admin only (spec 4.4, 12.1): no one else's
  // page, payload or script carries it (it is imported from its file, not the feature's index).
  const session = await getPageSession();
  const admin = session.state === "active" && isAdminEmail(session.email);
  return <SettingsIndex adminRow={admin ? <AdminRow /> : null} />;
}
