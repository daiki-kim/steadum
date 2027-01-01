import { getTranslations } from "next-intl/server";
import { connection } from "next/server";

import { DeleteAccountSection } from "@/features/settings/delete-account-section";
import { SettingsCategoryPage } from "@/features/settings/settings-page";
import { devLoginEnabled, googleClientId } from "@/server/auth";

export async function generateMetadata() {
  const t = await getTranslations("accountDeletion");
  return { title: `${t("title")} | Steadum` };
}

/** `/settings/delete-account` (spec 12.3): the withdrawal, with its re-authentication and typed confirmation. */
export default async function DeleteAccountSettingsPage() {
  // Read per request, like the login screen (B-070): the withdrawal re-authenticates with them.
  await connection();
  const t = await getTranslations("accountDeletion");
  return (
    <SettingsCategoryPage title={t("title")}>
      <DeleteAccountSection googleClientId={googleClientId() ?? null} devLogin={devLoginEnabled()} />
    </SettingsCategoryPage>
  );
}
