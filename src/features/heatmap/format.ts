import { formatDayWithWeekday, spokenDay } from "@/shared/time";

export { spokenDay };

/** A local date (`YYYY-MM-DD`) as a calendar day in `locale`, with the weekday (2026/11/29 (Sun), UX-6). */
export function formatDay(date: string, locale: string): string {
  return formatDayWithWeekday(date, locale);
}

/** The short month name of `YYYY-MM`. */
export function formatMonth(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
}

/** Short weekday names, Sunday first. */
export function weekdayNames(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  // 2023-01-01 is a Sunday.
  return Array.from({ length: 7 }, (_, d) => format.format(new Date(Date.UTC(2023, 0, 1 + d))));
}
