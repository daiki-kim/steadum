"use client";

import { useTranslations } from "next-intl";

import { WorkoutHistoryList } from "./history-list";

/** `/workouts/history`: the completed sessions (spec 6.6). The area nav above it leads back (UX-1). */
export function WorkoutHistoryScreen() {
  const t = useTranslations("workoutHistory");
  return (
    <>
      <h1 className="ui-page-title">{t("title")}</h1>
      <WorkoutHistoryList />
    </>
  );
}
