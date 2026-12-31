"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";
import { useQueueSuccess } from "@/client/use-queue-success";
import type { FirstRecords, OnboardingView } from "@/shared/onboarding";

/** `GET /api/v1/onboarding`: the caller's onboarding view, read again for Today's first-records card (ONB-7). */
export const ONBOARDING_PATH = "/api/v1/onboarding";

/** The cache entry of the pair for one round of the intro (a replay starts another). */
export const firstRecordsKey = (round: string) => ["onboarding", "first-records", round] as const;

export async function fetchFirstRecords(): Promise<FirstRecords | null> {
  return (await apiFetch<OnboardingView>({ method: "GET", path: ONBOARDING_PATH })).data.firstRecords;
}

/**
 * The changes that can make a first record (or take the last one away): anything under a workout session (its
 * completion, its sets, its deletion) and every food-entry path, a menu's included.
 */
const RECORD_PATH = /^\/api\/v1\/(?:workout-sessions|food-entries)(?:\/|$)|^\/api\/v1\/custom-menus\/[^/]+\/food-entries$/;

export function changesFirstRecords(path: string): boolean {
  return RECORD_PATH.test(path);
}

/**
 * Keeps the first-records pair of the frame's view in the query cache for the whole app (the app frame calls it,
 * so it runs on every screen): a change of the user's own that can make or remove a first record (a session
 * completed on the workout screens, a meal logged on the meals screen or from Today's dialog) marks the pair out
 * of date and reads it again at once, so Today is right when the user comes back to it. Nothing else re-reads it
 * here: not a focus, a reconnect or a timer.
 */
export function useFollowFirstRecords(view: OnboardingView): void {
  const queryClient = useQueryClient();
  const follows = view.firstRecords !== null;
  useQuery({
    queryKey: firstRecordsKey(view.round),
    queryFn: fetchFirstRecords,
    initialData: view.firstRecords ?? undefined,
    enabled: follows,
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // The frame does not show the pair: it only keeps the entry observed, so an invalidation reads it again.
    notifyOnChangeProps: [],
  });
  useQueueSuccess((job) => {
    if (follows && changesFirstRecords(job.request.path)) void queryClient.invalidateQueries({ queryKey: firstRecordsKey(view.round) });
  });
}

