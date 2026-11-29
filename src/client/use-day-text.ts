"use client";

import { useLocale } from "next-intl";
import { useCallback } from "react";

import { formatDayWithWeekday } from "@/shared/time";

/**
 * A calendar day (`YYYY-MM-DD`) with its weekday in the UI language, the one
 * form the screens write such a day in (2026/11/29 (Sun) in English, with the
 * Japanese weekday in Japanese, UX-6, `formatDayWithWeekday`). The day is a
 * calendar day, not an instant, so it never shifts with the owner's time zone.
 */
export function useDayText(): (date: string) => string {
  const locale = useLocale();
  return useCallback((date: string) => formatDayWithWeekday(date, locale), [locale]);
}
