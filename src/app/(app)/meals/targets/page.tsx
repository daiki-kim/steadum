import { getTranslations } from "next-intl/server";

import { NutritionTargetsScreen } from "@/features/meals";

export async function generateMetadata() {
  const t = await getTranslations("meals");
  return { title: `${t("targets.title")} | Steadum` };
}

/** `/meals/targets`: the daily nutrition targets and their history (spec 7.6). */
export default function Page() {
  return <NutritionTargetsScreen />;
}
