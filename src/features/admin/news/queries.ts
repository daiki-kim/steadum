"use client";

import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/client/api";

import { readAdmin } from "../queries";
import { ADMIN_NEWS_KEY, ADMIN_NEWS_PATH, adminNewsKey, adminNewsPath, type AdminNews } from "./model";

/** The admin's list: drafts, then scheduled, then published, in the API's order (NEWS-1). */
export function useAdminNewsList() {
  return useQuery({
    queryKey: ADMIN_NEWS_KEY,
    queryFn: async () => (await readAdmin<{ items: AdminNews[] }>(ADMIN_NEWS_PATH)).items,
  });
}

/** One item; `null` for an unknown or malformed id (the API's 404, shown as "not found"). */
export function useAdminNews(id: string) {
  return useQuery({
    queryKey: adminNewsKey(id),
    queryFn: async (): Promise<AdminNews | null> => {
      try {
        return await readAdmin<AdminNews>(adminNewsPath(id));
      } catch (error) {
        if (error instanceof ApiError && error.kind === "not_found") return null;
        throw error;
      }
    },
  });
}
