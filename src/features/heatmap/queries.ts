"use client";

import { apiFetch } from "@/client/api";
import type { Contributions } from "@/shared/contributions";

export const CONTRIBUTIONS_API = "/api/v1/contributions";

/**
 * Query key of the maps. Screens that record or correct a session or a food
 * entry invalidate it, so the maps are recounted (spec 11, 17.1).
 */
export const CONTRIBUTIONS_QUERY_KEY = ["contributions"] as const;

export async function fetchContributions(): Promise<Contributions> {
  return (await apiFetch<Contributions>({ method: "GET", path: CONTRIBUTIONS_API })).data;
}
