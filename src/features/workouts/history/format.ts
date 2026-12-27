"use client";

import { useFormatter, useLocale } from "next-intl";
import { useCallback } from "react";

import { formatDayWithWeekday } from "@/shared/time";

/**
 * A cardio time or pace as a clock: "5:46", "59:59", and with hours from an
 * hour on, "1:30:05" (WK-4). Whole seconds.
 */
export function clockText(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** Display helpers of the workout history and progress screens. */
export function useWorkoutFormat() {
  const format = useFormatter();
  const locale = useLocale();
  // A local date is a calendar day, not an instant: format it at UTC midnight in UTC.
  /** The day with its weekday (2026/11/29 (Sun), UX-6). */
  const day = useCallback((date: string) => formatDayWithWeekday(date, locale), [locale]);
  const shortDay = useCallback(
    (date: string) => format.dateTime(new Date(`${date}T00:00:00Z`), { timeZone: "UTC", month: "short", day: "numeric" }),
    [format],
  );
  /** kg are stored to the gram: up to 3 decimals, grouped. */
  const number = useCallback((value: number) => format.number(value, { maximumFractionDigits: 3 }), [format]);
  return { day, shortDay, number };
}
