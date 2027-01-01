"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";
import type { DayTarget, FoodDay } from "@/shared/nutrition";

export const ENTRIES_API = "/api/v1/food-entries";
export const entryPath = (id: string) => `${ENTRIES_API}/${encodeURIComponent(id)}`;
export const TARGETS_API = "/api/v1/nutrition-targets";

/** Every day query sits under this key, so one invalidation refreshes the day a record moved from and to. */
export const FOOD_DAYS_KEY = ["food-days"] as const;
export const foodDayKey = (date: string) => [...FOOD_DAYS_KEY, date] as const;

export const TARGETS_KEY = ["nutrition-targets"] as const;
export const TARGET_HISTORY_KEY = [...TARGETS_KEY, "history"] as const;

/** `GET /api/v1/food-days/[date]`: the four slots, totals and the target in force that day. */
export function useFoodDay(date: string, enabled = true) {
  return useQuery({
    queryKey: foodDayKey(date),
    queryFn: async () => (await apiFetch<FoodDay>({ method: "GET", path: `/api/v1/food-days/${date}` })).data,
    enabled,
  });
}

/** `ageYears`: the age on the owner's today (the editor's DRIs band, DESIGN-7), `null` without a birth date. */
export type TargetHistory = { today: string; ageYears: number | null; items: DayTarget[] };

/** Every target set, newest first, with the owner's today (the day a save starts on). */
export function useTargetHistory() {
  return useQuery({
    queryKey: TARGET_HISTORY_KEY,
    queryFn: async () => (await apiFetch<TargetHistory>({ method: "GET", path: `${TARGETS_API}/history` })).data,
  });
}

/**
 * What a logged food changes: the days (it may move between two) and the
 * meal contribution map (B-040 reads it under `["contributions"]`).
 */
export const ENTRY_INVALIDATES: unknown[][] = [[...FOOD_DAYS_KEY], ["contributions"]];
