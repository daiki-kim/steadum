"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch, ApiError } from "@/client/api";

import type { Exercise as CatalogExercise } from "@/shared/exercises";

import { isShown, type Exercise } from "./model";

export const EXERCISES_API = "/api/v1/exercises";

/** Every exercise query sits under this key, so one invalidation refreshes the list and the details. */
export const EXERCISES_KEY = ["exercises"] as const;

export const exercisePath = (id: string) => `${EXERCISES_API}/${encodeURIComponent(id)}`;

/**
 * The whole catalog (common + own, archived included), read once and narrowed
 * in the browser (`filterExercises`). Shared by the catalog screen and the
 * picker, so opening one after the other does not reload. Cardio exercises are
 * left out until the screens can show them (`isShown`, WK-4).
 */
export function useExerciseCatalog() {
  return useQuery({
    queryKey: [...EXERCISES_KEY, "catalog"],
    queryFn: async (): Promise<Exercise[]> =>
      (await apiFetch<{ items: CatalogExercise[] }>({ method: "GET", path: `${EXERCISES_API}?includeArchived=true` })).data.items.filter(isShown),
  });
}

/**
 * One exercise (archived included). A 404 resolves to `null` (not found or
 * not the user's), so the screen can tell it from a connection failure. A
 * cardio exercise is `null` too until the screens can show it (WK-4).
 */
export function useExercise(id: string) {
  return useQuery({
    queryKey: [...EXERCISES_KEY, "detail", id],
    queryFn: async (): Promise<Exercise | null> => {
      try {
        const exercise = (await apiFetch<CatalogExercise>({ method: "GET", path: exercisePath(id) })).data;
        return isShown(exercise) ? exercise : null;
      } catch (error) {
        if (error instanceof ApiError && error.kind === "not_found") return null;
        throw error;
      }
    },
  });
}
