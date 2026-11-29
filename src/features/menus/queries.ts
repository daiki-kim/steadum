"use client";

import { useQuery } from "@tanstack/react-query";

import { apiFetch, ApiError } from "@/client/api";
import type { MenuList } from "@/shared/menus";

import { menuPath, MENUS_API, type Menu } from "./model";

/** Every menu query sits under this key, so one invalidation refreshes lists and details. */
export const MENUS_KEY = ["custom-menus"] as const;
export const menuDetailKey = (id: string) => [...MENUS_KEY, "detail", id] as const;

/**
 * What an expansion into `date` changes: that day's meals (B-022 reads
 * `["food-days", date]`) and the meal contribution map (`["contributions"]`).
 */
export const expansionInvalidates = (date: string): unknown[][] => [["food-days", date], ["contributions"]];

/** The owner's menus (live ones, or all with `includeArchived`), each with its foods and totals. */
export function useMenus(includeArchived = false) {
  const path = includeArchived ? `${MENUS_API}?includeArchived=true` : MENUS_API;
  return useQuery({
    queryKey: [...MENUS_KEY, "list", includeArchived],
    queryFn: async () => (await apiFetch<MenuList>({ method: "GET", path })).data.items,
  });
}

/** One menu (archived included). A 404 resolves to `null`, so the screen can tell it from a connection failure. */
export function useMenu(id: string) {
  return useQuery({
    queryKey: menuDetailKey(id),
    queryFn: async () => {
      try {
        return (await apiFetch<Menu>({ method: "GET", path: menuPath(id) })).data;
      } catch (error) {
        if (error instanceof ApiError && error.kind === "not_found") return null;
        throw error;
      }
    },
  });
}
