"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";

import { leaveIfAccessLost, mayBeAccessLost } from "./access";
import { ALLOWLIST_KEY, ALLOWLIST_PATH, INVITES_KEY, INVITES_PATH, type AllowedAccount, type Invite } from "./model";

/** Reads one admin resource; a refusal that may be a lost session leaves the screen (./access.ts). */
export async function readAdmin<T>(path: string): Promise<T> {
  try {
    return (await apiFetch<T>({ method: "GET", path })).data;
  } catch (error) {
    if (mayBeAccessLost(error)) await leaveIfAccessLost();
    throw error;
  }
}

export function useInvites() {
  return useQuery({
    queryKey: INVITES_KEY,
    queryFn: async () => (await readAdmin<{ invites: Invite[] }>(INVITES_PATH)).invites,
  });
}

export function useAllowlist() {
  return useQuery({
    queryKey: ALLOWLIST_KEY,
    queryFn: async () => (await readAdmin<{ accounts: AllowedAccount[] }>(ALLOWLIST_PATH)).accounts,
  });
}
