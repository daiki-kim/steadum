"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";

import { ALLOWLIST_KEY, ALLOWLIST_PATH, INVITES_KEY, INVITES_PATH, type AllowedAccount, type Invite } from "./model";

export function useInvites() {
  return useQuery({
    queryKey: INVITES_KEY,
    queryFn: async () => (await apiFetch<{ invites: Invite[] }>({ method: "GET", path: INVITES_PATH })).data.invites,
  });
}

export function useAllowlist() {
  return useQuery({
    queryKey: ALLOWLIST_KEY,
    queryFn: async () => (await apiFetch<{ accounts: AllowedAccount[] }>({ method: "GET", path: ALLOWLIST_PATH })).data.accounts,
  });
}
