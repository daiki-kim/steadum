"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { apiFetch } from "@/client/api";

/** The unread count of the news bell (DESIGN-9 §3.1); `/news` sets it to 0 once it has marked the list read. */
export const NEWS_STATUS_KEY = ["news", "status"] as const;

export type NewsStatus = { unread: number };

/** A navigation re-reads the count only once it is older than this; a window focus always does. */
export const NEWS_STATUS_STALE_MS = 60_000;

const fetchNewsStatus = async () => (await apiFetch<NewsStatus>({ method: "GET", path: "/api/v1/news/status" })).data;

const statusQuery = { queryKey: NEWS_STATUS_KEY, queryFn: fetchNewsStatus, staleTime: NEWS_STATUS_STALE_MS, retry: false } as const;

/**
 * The news unread count for the chrome. `seed` is the server's count at first
 * paint (the app frame reads it with the session), so the dot is right before
 * any script runs; `null` (the server could not read it) starts without one and
 * reads it here. Re-read on every window focus and on a navigation once the
 * count is a minute old; never polled. A failed read is no count (no dot),
 * never an error in the bar.
 */
export function useNewsUnread(seed: number | null): number {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const query = useQuery({
    ...statusQuery,
    ...(seed === null ? {} : { initialData: { unread: seed } }),
    refetchOnWindowFocus: "always",
  });
  useEffect(() => {
    // Deduplicated with a read on its way and skipped while the count is fresh (both chrome links call this).
    void queryClient.prefetchQuery(statusQuery);
  }, [pathname, queryClient]);
  return query.isError ? 0 : (query.data?.unread ?? 0);
}
