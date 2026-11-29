import { getTranslations } from "next-intl/server";

import { ExerciseProgressScreen } from "@/features/workouts/progress";
import { DEFAULT_PROGRESS_RANGE, isProgressRange } from "@/shared/workouts/progress";

export async function generateMetadata() {
  const t = await getTranslations("workoutProgress");
  return { title: `${t("fallbackTitle")} | Steadum` };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * `/workouts/exercises/[id]/progress?range=&metric=` (spec 6.7). The period
 * and the value come from the URL so a reload keeps them; unknown values fall
 * back to 90 days and the record mode's first value. The id is checked by the
 * API (unknown, malformed and other users' ids are the same 404).
 */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const query = await searchParams;
  const range = first(query.range);
  return (
    <ExerciseProgressScreen
      exerciseId={id}
      initialRange={isProgressRange(range) ? range : DEFAULT_PROGRESS_RANGE}
      initialMetric={first(query.metric) ?? null}
    />
  );
}
