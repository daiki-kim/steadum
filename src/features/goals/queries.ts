"use client";

import { apiFetch } from "@/client/api";
import { BODY_QUERY_KEY } from "@/features/body";
import type { BodyGoalsView } from "@/shared/goals";

export const GOALS_API = "/api/v1/body-goals";

/**
 * Under the body composition key on purpose: every body composition save invalidates
 * `BODY_QUERY_KEY`, so the current value and the differences follow a new or corrected
 * record (spec 17.3) without the body screens knowing about goals.
 */
export const goalsKey = [...BODY_QUERY_KEY, "goals"] as const;

export async function fetchGoals(): Promise<BodyGoalsView> {
  return (await apiFetch<BodyGoalsView>({ method: "GET", path: GOALS_API })).data;
}
