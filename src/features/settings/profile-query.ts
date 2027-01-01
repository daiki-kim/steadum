"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "@/client/api";
import type { Profile } from "@/shared/profile";

import { PROFILE_QUERY } from "./profile-fields";

/** The owner's profile, one cache entry for the Settings list and every page that shows it. */
export function useProfileQuery() {
  return useQuery({
    queryKey: PROFILE_QUERY,
    queryFn: async () => (await apiFetch<Profile>({ method: "GET", path: "/api/v1/profile" })).data,
  });
}
