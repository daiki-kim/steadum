import { getTranslations } from "next-intl/server";

import { OnboardingReplay } from "@/features/onboarding";
import { SettingsCategoryPage } from "@/features/settings/settings-page";

export async function generateMetadata() {
  const t = await getTranslations("onboarding.replay");
  return { title: `${t("title")} | Steadum` };
}

/** `/settings/guide` (spec 4.5, 12.1): shows the intro and the area hints again. */
export default async function GuideSettingsPage() {
  const t = await getTranslations("onboarding.replay");
  return (
    <SettingsCategoryPage title={t("title")}>
      <OnboardingReplay />
    </SettingsCategoryPage>
  );
}
