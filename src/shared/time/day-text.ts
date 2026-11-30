/**
 * A calendar day (`YYYY-MM-DD`) with its weekday, the one way the screens
 * write a day that carries its weekday (UX-6): ja "2026/11/29" followed by the
 * weekday in brackets, en "2026/11/29 (Sun)". Month and day are zero-padded. The
 * day is a calendar day, not an instant, so it never shifts with a time zone.
 */
const WEEKDAYS = {
  ja: ["日", "月", "火", "水", "木", "金", "土"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
} as const;

function languageOf(locale: string): "ja" | "en" {
  return locale.toLowerCase().startsWith("en") ? "en" : "ja";
}

export function formatDayWithWeekday(date: string, locale: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const language = languageOf(locale);
  const name = WEEKDAYS[language][weekday];
  return language === "en" ? `${formatDay(date)} (${name})` : `${formatDay(date)}(${name})`;
}

/**
 * A calendar day without its weekday, the one form of every other full date
 * (UI-1): "2026/06/15" in ja and en alike, year first and zero-padded, so an
 * en table never reads month-first. Chart axes and figure tiles keep their
 * short month-and-day form instead. Both languages write the same digits, so
 * it takes no locale.
 */
export function formatDay(date: string): string {
  const [year, month, day] = date.split("-");
  return `${year}/${month}/${day}`;
}

/**
 * The same day as words for a screen reader, where the digits and the
 * bracketed weekday read poorly (the ja long date with its weekday / Sunday, November 29,
 * 2026). Only for names that have no visible text of their own (heatmap
 * cells); a name that repeats visible text uses `formatDayWithWeekday`.
 */
export function spokenDay(date: string, locale: string): string {
  return new Intl.DateTimeFormat(languageOf(locale) === "en" ? "en-US" : "ja-JP", { dateStyle: "full", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`),
  );
}
