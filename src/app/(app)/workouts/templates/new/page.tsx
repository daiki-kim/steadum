import { getTranslations } from "next-intl/server";

import { NewTemplateScreen } from "@/features/templates";

export async function generateMetadata() {
  const t = await getTranslations("templates");
  return { title: `${t("newTitle")} | Steadum` };
}

/** `/workouts/templates/new`: create a template (spec 6.3). */
export default function Page() {
  return <NewTemplateScreen />;
}
