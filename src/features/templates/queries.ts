"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch, ApiError } from "@/client/api";

import { templatePath, TEMPLATES_API, type Template } from "./model";

/**
 * Every template query sits under this key (B-014's start-from-a-template
 * list reads `[...TEMPLATES_KEY, "list"]`), so one invalidation refreshes them all.
 */
export const TEMPLATES_KEY = ["workout-templates"] as const;
export const templateDetailKey = (id: string) => [...TEMPLATES_KEY, "detail", id] as const;

/** The owner's templates (live ones, or all with `includeArchived`). */
export function useTemplateList(includeArchived = false) {
  const path = includeArchived ? `${TEMPLATES_API}?includeArchived=true` : TEMPLATES_API;
  return useQuery({
    queryKey: [...TEMPLATES_KEY, "manage", includeArchived],
    queryFn: async () => (await apiFetch<{ items: Template[] }>({ method: "GET", path })).data.items,
  });
}

/** One template (archived included). A 404 resolves to `null`, so the screen can tell it from a connection failure. */
export function useTemplate(id: string) {
  return useQuery({
    queryKey: templateDetailKey(id),
    queryFn: async () => {
      try {
        return (await apiFetch<Template>({ method: "GET", path: templatePath(id) })).data;
      } catch (error) {
        if (error instanceof ApiError && error.kind === "not_found") return null;
        throw error;
      }
    },
  });
}
