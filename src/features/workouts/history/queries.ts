"use client";

import { useInfiniteQuery } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";
import type { WorkoutHistoryPage } from "@/shared/workouts/progress";

export const HISTORY_API = "/api/v1/workout-history";

/**
 * Query key of the history. Screens that correct or delete a session may
 * invalidate it; the list also refetches whenever it is mounted (no stale time).
 */
export const HISTORY_QUERY_KEY = ["workout-history"] as const;

/** Completed sessions, newest first, a page at a time (`fetchNextPage`). */
export function useWorkoutHistory() {
  return useInfiniteQuery({
    queryKey: HISTORY_QUERY_KEY,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      (
        await apiFetch<WorkoutHistoryPage>({
          method: "GET",
          path: pageParam ? `${HISTORY_API}?cursor=${encodeURIComponent(pageParam)}` : HISTORY_API,
        })
      ).data,
    getNextPageParam: (last) => last.nextCursor,
  });
}
