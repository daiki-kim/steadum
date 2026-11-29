import { getTranslations } from "next-intl/server";

import { GoalsScreen } from "@/features/goals";

export async function generateMetadata() {
  const t = await getTranslations("goals");
  return { title: `${t("title")} | Steadum` };
}

/** Body goals (spec 9), under the Progress area (DESIGN.md Navigation and URLs). */
export default function Page() {
  return <GoalsScreen />;
}
