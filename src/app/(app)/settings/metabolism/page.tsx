import { getTranslations } from "next-intl/server";

import { MetabolismSettings } from "@/features/settings/metabolism-settings";

export async function generateMetadata() {
  const t = await getTranslations("metabolism");
  return { title: `${t("title")} | Steadum` };
}

export default function MetabolismSettingsPage() {
  return <MetabolismSettings />;
}
