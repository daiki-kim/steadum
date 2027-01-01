import { getTranslations } from "next-intl/server";

import { AccountSection } from "@/features/settings/account-section";
import { SettingsCategoryPage } from "@/features/settings/settings-page";

export async function generateMetadata() {
  const t = await getTranslations("settings");
  return { title: `${t("account")} | Steadum` };
}

/** `/settings/account` (spec 12.1): this session's Google account and sign-out. */
export default async function AccountSettingsPage() {
  const t = await getTranslations("settings");
  return (
    <SettingsCategoryPage title={t("account")}>
      <AccountSection />
    </SettingsCategoryPage>
  );
}
