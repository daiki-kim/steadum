"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch, ApiError } from "@/client/api";
import { CONTRIBUTIONS_QUERY_KEY } from "@/features/heatmap";
import { HISTORY_QUERY_KEY } from "@/features/workouts/history";
import { TEMPLATES_API, TEMPLATES_KEY } from "@/features/templates";
import { PROGRESS_QUERY_KEY } from "@/features/workouts/progress";

import type { ExerciseTarget, Template, WorkoutSession } from "./model";

export const SESSIONS_API = "/api/v1/workout-sessions";

export const sessionPath = (id: string) => `${SESSIONS_API}/${encodeURIComponent(id)}`;
export const entryPath = (sessionId: string, entryId: string) => `${sessionPath(sessionId)}/exercises/${encodeURIComponent(entryId)}`;
export const setsPath = (sessionId: string, entryId: string) => `${entryPath(sessionId, entryId)}/sets`;
export const setPath = (sessionId: string, entryId: string, setId: string) => `${setsPath(sessionId, entryId)}/${encodeURIComponent(setId)}`;

/** Every session read (detail, day list, active) sits under this key, so one invalidation refreshes them all. */
export const SESSIONS_KEY = ["workout-sessions"] as const;
export const sessionKey = (id: string) => [...SESSIONS_KEY, "detail", id] as const;
export const dayKey = (date: string) => [...SESSIONS_KEY, "day", date] as const;
export const ACTIVE_KEY = [...SESSIONS_KEY, "active"] as const;
/** Targets change only when exercises are added, removed or reordered, not on every set edit. */
export const TARGETS_KEY = ["workout-targets"] as const;
export const targetsKey = (id: string) => [...TARGETS_KEY, id] as const;

/**
 * What every change of a session invalidates: the session reads and the
 * contribution maps (B-040), the history and the exercise progress (B-015),
 * which count completed sessions — recording,
 * correcting and deleting all recount them (spec 6.6, 11, 17.1).
 */
export const SESSION_INVALIDATES: unknown[][] = [[...SESSIONS_KEY], [...CONTRIBUTIONS_QUERY_KEY], [...HISTORY_QUERY_KEY], [...PROGRESS_QUERY_KEY]];
/**
 * What deleting a session invalidates: as any change, but not the deleted
 * session's own read, which would only be answered 404 (an error in the
 * console, QA-4) while the screen leaves for its day.
 */
export const SESSION_DELETE_INVALIDATES: unknown[][] = [
  [...SESSIONS_KEY, "day"],
  [...ACTIVE_KEY],
  ...SESSION_INVALIDATES.filter((key) => key[0] !== SESSIONS_KEY[0]),
];
/** Adding, removing or reordering exercises also moves the targets (B-013: k-th entry ↔ k-th target). */
export const EXERCISES_INVALIDATES: unknown[][] = [...SESSION_INVALIDATES, [...TARGETS_KEY]];

/** One session; a 404 (deleted, unknown, someone else's) resolves to `null`. */
export function useSession(id: string) {
  return useQuery({
    queryKey: sessionKey(id),
    queryFn: async () => {
      try {
        return (await apiFetch<WorkoutSession>({ method: "GET", path: sessionPath(id) })).data;
      } catch (error) {
        if (error instanceof ApiError && error.kind === "not_found") return null;
        throw error;
      }
    },
  });
}

/** The previous results to aim for (B-013), one item per exercise in display order. */
export function useTargets(id: string, enabled: boolean) {
  return useQuery({
    queryKey: targetsKey(id),
    queryFn: async () => (await apiFetch<{ items: ExerciseTarget[] }>({ method: "GET", path: `${sessionPath(id)}/targets` })).data.items,
    enabled,
    retry: false,
  });
}

/** Sessions started on `date` in the user's time zone, in progress ones included. */
export function useDaySessions(date: string) {
  return useQuery({
    queryKey: dayKey(date),
    queryFn: async () => (await apiFetch<{ items: WorkoutSession[] }>({ method: "GET", path: `${SESSIONS_API}?date=${encodeURIComponent(date)}` })).data.items,
  });
}

/** The session in progress, or `null`. */
export function useActiveSession() {
  return useQuery({
    queryKey: ACTIVE_KEY,
    queryFn: async () => (await apiFetch<{ session: WorkoutSession | null }>({ method: "GET", path: `${SESSIONS_API}/active` })).data.session,
  });
}

/** Live templates to start from (B-011); managing them is B-011U. */
export function useTemplates() {
  return useQuery({
    queryKey: [...TEMPLATES_KEY, "list"],
    queryFn: async () => (await apiFetch<{ items: Template[] }>({ method: "GET", path: TEMPLATES_API })).data.items,
  });
}
