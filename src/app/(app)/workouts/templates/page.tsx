import { getTranslations } from "next-intl/server";

import { TemplateListScreen } from "@/features/templates";

export async function generateMetadata() {
  const t = await getTranslations("templates");
  return { title: `${t("title")} | Steadum` };
}

/** `/workouts/templates` (spec 6.3): the owner's workout templates. */
export default function Page() {
  return <TemplateListScreen />;
}
