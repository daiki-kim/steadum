"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";
import { BODY_QUERY_KEY } from "@/features/body";
import { NUTRITION_TREND_MAX_DAYS, type NutritionTrend } from "@/shared/nutrition-trend";
import type { BodyTrend } from "@/shared/body";
import { progressRangeStart, type ProgressRange } from "@/shared/workouts/progress";
import { addDays } from "@/shared/time";

export const NUTRITION_TREND_API = "/api/v1/food-days/trend";
export const BODY_TREND_API = "/api/v1/body-records/trend";

/**
 * Under the meal day key on purpose: the meal screens invalidate
 * `["food-days"]` after every change, so the trend is recounted too.
 */
export const nutritionTrendKey = (from: string, to: string) => ["food-days", "trend", from, to] as const;

/** Under the body composition key: every body record save invalidates `BODY_QUERY_KEY` (B-030). */
export const bodyTrendKey = (from: string, to: string) => [...BODY_QUERY_KEY, "trend", from, to] as const;

/**
 * The days a range asks the APIs for, ending `today`. `all` asks for the
 * longest period the APIs allow (both trends have the same limit); the charts
 * then start at the first recorded day.
 */
export function rangePeriod(range: ProgressRange, today: string): { from: string; to: string } {
  return { from: progressRangeStart(range, today) ?? addDays(today, -(NUTRITION_TREND_MAX_DAYS - 1)), to: today };
}

/** Another period keeps the previous points on screen until the new ones arrive. */
export function useNutritionTrend(from: string, to: string) {
  return useQuery({
    queryKey: nutritionTrendKey(from, to),
    queryFn: async () => (await apiFetch<NutritionTrend>({ method: "GET", path: `${NUTRITION_TREND_API}?from=${from}&to=${to}` })).data,
    placeholderData: keepPreviousData,
  });
}

export function useBodyTrend(from: string, to: string) {
  return useQuery({
    queryKey: bodyTrendKey(from, to),
    queryFn: async () => (await apiFetch<BodyTrend>({ method: "GET", path: `${BODY_TREND_API}?from=${from}&to=${to}` })).data,
    placeholderData: keepPreviousData,
  });
}
