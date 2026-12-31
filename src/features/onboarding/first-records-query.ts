"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";
import type { MutationRequest } from "@/client/mutation-queue";
import { useQueueSuccess } from "@/client/use-queue-success";
import type { FirstRecords, LogFocus, OnboardingView } from "@/shared/onboarding";

/** `GET /api/v1/onboarding`: the caller's onboarding view, read again for Today's first-records card (ONB-7). */
export const ONBOARDING_PATH = "/api/v1/onboarding";

/** The cache entry of the pair for one round of the intro (a replay starts another). */
export const firstRecordsKey = (round: string) => ["onboarding", "first-records", round] as const;

export async function fetchFirstRecords(): Promise<FirstRecords | null> {
  return (await apiFetch<OnboardingView>({ method: "GET", path: ONBOARDING_PATH })).data.firstRecords;
}

/** The rows a focus asks for (ONB-7): one for Workouts or Meals, both (workout first) for Both or unanswered. */
export function firstRecordKinds(focus: LogFocus | null): (keyof FirstRecords)[] {
  if (focus === "workouts") return ["workouts"];
  if (focus === "meals") return ["meals"];
  return ["workouts", "meals"];
}

const SESSIONS = /^\/api\/v1\/workout-sessions$/;
const SESSION = /^\/api\/v1\/workout-sessions\/[^/]+$/;
const ENTRIES = /^\/api\/v1\/food-entries$|^\/api\/v1\/custom-menus\/[^/]+\/food-entries$/;
const ENTRY = /^\/api\/v1\/food-entries\/[^/]+$/;

/**
 * The changes that can flip the pair: a session created, completed or deleted; a food entry created (one by one
 * or from a menu) or deleted. Not the autosaves of a session in progress (its sets, order, notes) or an entry's
 * edit, which cannot make or remove the first record of an area.
 */
export function changesFirstRecords({ method, path, body }: MutationRequest): boolean {
  if (SESSIONS.test(path)) return method === "POST";
  if (SESSION.test(path)) return method === "DELETE" || (method === "PATCH" && (body as { status?: unknown } | undefined)?.status === "completed");
  if (ENTRIES.test(path)) return method === "POST";
  if (ENTRY.test(path)) return method === "DELETE";
  return false;
}

/**
 * Keeps the first-records pair of the frame's view in the query cache for the whole app (the app frame calls it,
 * so it runs on every screen): a change of the user's own that can make or remove a first record (a session
 * completed on the workout screens, a meal logged on the meals screen or from Today's dialog) marks the pair out
 * of date and reads it again at once, so Today is right when the user comes back to it. Nothing else re-reads it
 * here: not a focus, a reconnect or a timer. It stops once the card cannot change any more in this tab: the user
 * has dismissed it here (`todayDismissed`), or every row its focus asks for is done.
 */
export function useFollowFirstRecords(view: OnboardingView, todayDismissed: boolean): void {
  const queryClient = useQueryClient();
  const key = firstRecordsKey(view.round);
  const known = queryClient.getQueryData<FirstRecords | null>(key) ?? view.firstRecords;
  const follows = view.firstRecords !== null && !todayDismissed && !(known && firstRecordKinds(view.focus).every((kind) => known[kind]));
  useQuery({
    queryKey: key,
    queryFn: fetchFirstRecords,
    initialData: view.firstRecords ?? undefined,
    enabled: follows,
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // The frame shows nothing of the pair; it re-renders only to stop following once the card is complete.
    notifyOnChangeProps: ["data"],
  });
  useQueueSuccess((job) => {
    if (follows && changesFirstRecords(job.request)) void queryClient.invalidateQueries({ queryKey: key });
  });
}

