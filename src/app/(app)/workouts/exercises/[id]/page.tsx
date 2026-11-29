import { getTranslations } from "next-intl/server";

import { ExerciseDetailScreen } from "@/features/exercises";

export async function generateMetadata() {
  const t = await getTranslations("exercises");
  return { title: `${t("detailTitle")} | Steadum` };
}

/**
 * `/workouts/exercises/[id]`: a common exercise read-only, an own one editable
 * and archivable (spec 6.1). The id is checked by the API (a malformed, unknown
 * or another user's id is the same 404), so the screen shows "not found" for all.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExerciseDetailScreen id={id} />;
}
