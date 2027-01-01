import { getTranslations } from "next-intl/server";

import { ExportSection } from "@/features/settings/export-section";
import { SettingsCategoryPage } from "@/features/settings/settings-page";

export async function generateMetadata() {
  const t = await getTranslations("dataExport");
  return { title: `${t("title")} | Steadum` };
}

/** `/settings/export` (spec 12.2): every record the user owns as one JSON file. */
export default async function ExportSettingsPage() {
  const t = await getTranslations("dataExport");
  return (
    <SettingsCategoryPage title={t("title")}>
      <ExportSection />
    </SettingsCategoryPage>
  );
}
