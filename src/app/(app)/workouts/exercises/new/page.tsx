import { getTranslations } from "next-intl/server";

import { NewExerciseScreen } from "@/features/exercises";

export async function generateMetadata() {
  const t = await getTranslations("exercises");
  return { title: `${t("newTitle")} | Steadum` };
}

/** `/workouts/exercises/new`: create an own exercise (spec 6.1). */
export default function Page() {
  return <NewExerciseScreen />;
}
