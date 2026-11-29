"use client";

import { createContext, useContext, useEffect } from "react";

/**
 * Lets a part of the day screen hold the day it shows while the user is in
 * the middle of something on it (a correction or delete dialog), so `/meals`
 * does not move on to the new day under an open dialog at midnight.
 */
export const DayHoldContext = createContext<(delta: 1 | -1) => void>(() => undefined);

/** Holds the shown day while `active`. */
export function useDayHold(active: boolean) {
  const change = useContext(DayHoldContext);
  useEffect(() => {
    if (!active) return;
    change(1);
    return () => change(-1);
  }, [active, change]);
}
