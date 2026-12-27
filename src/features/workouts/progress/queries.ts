"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch, ApiError } from "@/client/api";
import type { ExerciseProgress, ProgressRange } from "@/shared/workouts/progress";

/** The progress this screen can show: cardio has no chart here yet (WK-5). */
export type ShownProgress = Exclude<ExerciseProgress, { recordMode: "cardio" }>;

/** Every progress query sits under this key; invalidate it after correcting or deleting a session. */
export const PROGRESS_QUERY_KEY = ["workout-progress"] as const;

export const progressApi = (exerciseId: string, range: ProgressRange) =>
  `/api/v1/exercises/${encodeURIComponent(exerciseId)}/progress?range=${range}`;

/**
 * The progress of one exercise over `range`. A 404 resolves to `null` (an
 * unknown or another user's exercise), so the screen tells it from a
 * connection failure. Switching the range keeps the previous points of the
 * same exercise on screen until the new ones arrive. A cardio exercise is
 * `null` too until the screen can chart it (WK-5).
 */
export function useExerciseProgress(exerciseId: string, range: ProgressRange) {
  return useQuery({
    queryKey: [...PROGRESS_QUERY_KEY, exerciseId, range],
    queryFn: async (): Promise<ShownProgress | null> => {
      try {
        const progress = (await apiFetch<ExerciseProgress>({ method: "GET", path: progressApi(exerciseId, range) })).data;
        return progress.recordMode === "cardio" ? null : progress;
      } catch (error) {
        if (error instanceof ApiError && error.kind === "not_found") return null;
        throw error;
      }
    },
    // Another period of the same exercise keeps its points on screen while loading;
    // another exercise never shows the previous exercise's points.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === exerciseId ? previous : undefined),
  });
}
