import { getTranslations } from "next-intl/server";

import { WorkoutHistoryScreen } from "@/features/workouts/history";

export async function generateMetadata() {
  const t = await getTranslations("workoutHistory");
  return { title: `${t("title")} | Steadum` };
}

/** `/workouts/history`: completed sessions, newest first (spec 6.6). */
export default function Page() {
  return <WorkoutHistoryScreen />;
}
