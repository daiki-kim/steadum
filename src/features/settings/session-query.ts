"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";

export type SessionUser = { id: string; email: string };

export const SESSION_QUERY = ["auth-session"];

/** This session's account, one cache entry for the Settings list's account row and the account page. */
export function useSessionQuery() {
  return useQuery({
    queryKey: SESSION_QUERY,
    queryFn: async () => (await apiFetch<{ user: SessionUser }>({ method: "GET", path: "/api/v1/auth/session" })).data.user,
  });
}
