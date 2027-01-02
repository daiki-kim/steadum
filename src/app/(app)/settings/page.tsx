import { getTranslations } from "next-intl/server";

import { SettingsIndex } from "@/features/settings/settings-index";

export async function generateMetadata() {
  const t = await getTranslations("pages.settings");
  return { title: `${t("title")} | Steadum` };
}

/** `/settings` (DESIGN-6): the list of categories, each its own page under `/settings/<slug>`. The admin console is reached from the chrome (DESIGN-9). */
export default function SettingsPage() {
  return <SettingsIndex />;
}
