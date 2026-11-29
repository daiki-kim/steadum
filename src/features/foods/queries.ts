"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { apiFetch, ApiError } from "@/client/api";
import type { FoodList } from "@/shared/foods";

import { FOODS_API, listPath, type Food, type FoodFilters } from "./model";

/** Every food query sits under this key, so one invalidation refreshes lists and details. */
export const FOODS_KEY = ["foods"] as const;

export const foodPath = (id: string) => `${FOODS_API}/${encodeURIComponent(id)}`;
export const foodDetailKey = (id: string) => [...FOODS_KEY, "detail", id] as const;

/** How long the search text rests before it is sent (one request per pause, not per key). */
export const SEARCH_DEBOUNCE_MS = 250;

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Foods matching `filters`, searched by the API (common + own, `{ items,
 * hasMore }`). The text is debounced; the previous result stays on screen
 * while the next one loads (`isPlaceholderData`).
 */
export function useFoodSearch(filters: FoodFilters) {
  const path = useDebounced(listPath(filters), SEARCH_DEBOUNCE_MS);
  return useQuery({
    queryKey: [...FOODS_KEY, "list", path],
    queryFn: async () => (await apiFetch<FoodList>({ method: "GET", path })).data,
    placeholderData: keepPreviousData,
  });
}

/**
 * One food (archived included). A 404 resolves to `null` (not found or not
 * the user's), so the screen can tell it from a connection failure.
 */
export function useFood(id: string) {
  return useQuery({
    queryKey: foodDetailKey(id),
    queryFn: async () => {
      try {
        return (await apiFetch<Food>({ method: "GET", path: foodPath(id) })).data;
      } catch (error) {
        if (error instanceof ApiError && error.kind === "not_found") return null;
        throw error;
      }
    },
  });
}
