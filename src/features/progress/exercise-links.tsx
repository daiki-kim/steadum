"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { CATALOG_HREF, exerciseProgressHref } from "@/features/exercises";
import { useWorkoutHistory } from "@/features/workouts/history";
import type { HistorySession } from "@/shared/workouts/progress";
import { Card, Loading, Notice, Unavailable } from "@/ui";

/** At most this many recent exercises are listed; the catalog link reaches the rest. */
export const RECENT_EXERCISES_MAX = 8;

type RecentExercise = { id: string; name: string };

/**
 * The distinct exercises of `sessions` (newest first) that still exist and
 * have a recorded working set there (an exercise only added, or with warm-ups
 * only, has no progress to show), in the order last trained.
 */
export function recentExercises(sessions: readonly HistorySession[], max = RECENT_EXERCISES_MAX): RecentExercise[] {
  const seen = new Map<string, RecentExercise>();
  for (const session of sessions) {
    for (const exercise of session.exercises) {
      if (exercise.exerciseId === null || exercise.workingSets === 0 || seen.has(exercise.exerciseId)) continue;
      seen.set(exercise.exerciseId, { id: exercise.exerciseId, name: exercise.name });
      if (seen.size >= max) return [...seen.values()];
    }
  }
  return [...seen.values()];
}

/**
 * The way from Progress to Exercise progress (spec 3.3, 6.7, B-015): the exercises of
 * the latest completed sessions, each a link to its own progress, and the
 * catalog for any other exercise.
 */
export function ExerciseProgressLinks() {
  const t = useTranslations("progressScreen.exercises");
  const history = useWorkoutHistory();
  const recent = recentExercises(history.data?.pages[0]?.items ?? []);
  return (
    <Card title={t("title")} headingLevel={3} region className="pg-card" data-testid="exercise-progress-links">
      {history.isPending ? (
        <Loading />
      ) : history.isError && !history.data ? (
        <Unavailable headingLevel={4} onRetry={() => void history.refetch()} />
      ) : recent.length === 0 ? (
        <div className="pg-empty">
          <Notice plain>{t("empty")}</Notice>
          <Link className="ui-button ui-button--secondary" href="/workouts">
            {t("emptyAction")}
          </Link>
        </div>
      ) : (
        <ul className="pg-exercises">
          {recent.map((exercise) => {
            const name = exercise.name;
            return (
              <li key={exercise.id}>
                <Link className="pg-exercises__link" href={exerciseProgressHref(exercise.id)}>
                  {t("open", { name })}
                  <span aria-hidden="true">→</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <p className="pg-links">
        <Link className="ui-button ui-button--secondary" href={CATALOG_HREF}>
          {t("catalog")}
        </Link>
      </p>
    </Card>
  );
}
