"use client";

import { useFormatter, useLocale } from "next-intl";
import { useCallback } from "react";

import { formatDayWithWeekday } from "@/shared/time";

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
  /** Year, month and day in digits ("2026/11/18"), for narrow table columns. */
  const numericDay = useCallback(
    (date: string) => format.dateTime(new Date(`${date}T00:00:00Z`), { timeZone: "UTC", year: "numeric", month: "numeric", day: "numeric" }),
    [format],
  );
  /** kg are stored to the gram: up to 3 decimals, grouped. */
  const number = useCallback((value: number) => format.number(value, { maximumFractionDigits: 3 }), [format]);
  return { day, shortDay, numericDay, number };
}
