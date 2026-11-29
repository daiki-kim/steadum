"use client";

import { useTimeZone } from "next-intl";
import { useState, useSyncExternalStore } from "react";

import { DEFAULT_TIME_ZONE } from "@/shared/profile";
import { todayIn } from "@/shared/time";

/** How often an open screen re-reads the clock, besides the tab coming back and the window regaining focus. */
export const TODAY_CHECK_MS = 60_000;

/** The owner's time zone (the profile's, provided by the app's intl provider). */
export function useUserTimeZone(): string {
  return useTimeZone() ?? DEFAULT_TIME_ZONE;
}

/** Re-reads the clock every minute, when the tab comes back to the front and when the window regains focus. */
function subscribeClock(onChange: () => void): () => void {
  const timer = setInterval(onChange, TODAY_CHECK_MS);
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
  };
}

export type OwnerTodayOptions = {
  /**
   * While true the hook keeps returning the day it returned last, so a choice
   * in progress (an open dialog, an unsent or refused change made for that
   * day) is not pulled onto the next day at midnight. Once false it returns
   * today again.
   */
  hold?: boolean;
};

/**
 * Today (YYYY-MM-DD) in the owner's time zone, following the browser's clock
 * so a screen left open past midnight moves to the new day (lessons: crossing midnight).
 *
 * - `serverToday` is what the server rendered with; the server render and
 *   hydration use it, so the markup matches. Without it they read the clock
 *   (only for screens that do not show the day in their markup).
 * - The clock is re-read every minute (`TODAY_CHECK_MS`), when the tab becomes
 *   visible and when the window regains focus.
 * - `hold` (see `OwnerTodayOptions`) is decided by the caller: which dialogs
 *   and unsent changes keep the screen on its day differs per screen.
 */
export function useOwnerToday(serverToday?: string, { hold = false }: OwnerTodayOptions = {}): string {
  const timeZone = useUserTimeZone();
  const live = useSyncExternalStore(
    subscribeClock,
    () => todayIn(timeZone),
    () => serverToday ?? todayIn(timeZone),
  );
  const [shown, setShown] = useState(live);
  if (!hold && shown !== live) setShown(live);
  return hold ? shown : live;
}
