"use client";

import { useOwnerToday } from "@/client/use-owner-today";

export { useUserTimeZone } from "@/client/use-owner-today";

/**
 * Today for the workout day screen: `useOwnerToday` (src/client) with `hold`
 * (a start unsent, refused or being decided in its dialog keeps the screen on
 * its day). Kept under its B-014 name so callers written against it still
 * build (HARNESS-3); new code calls `useOwnerToday` directly.
 */
export function useToday(serverToday: string, hold: boolean): string {
  return useOwnerToday(serverToday, { hold });
}
