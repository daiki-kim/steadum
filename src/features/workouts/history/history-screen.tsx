"use client";

import { useTranslations } from "next-intl";

import { Card, Page } from "@/ui";

import { WorkoutHistoryList } from "./history-list";

/** `/workouts/history`: the completed sessions (spec 6.6). The area nav above it leads back (UX-1). */
export function WorkoutHistoryScreen() {
  const t = useTranslations("workoutHistory");
  return (
    <Page title={t("title")}>
      {/* The rows sit inside a card like every other list (UI-5). */}
      <Card>
        <WorkoutHistoryList />
      </Card>
    </Page>
  );
}
