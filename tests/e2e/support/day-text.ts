/**
 * The form the screens write a day with its weekday in (UX-6, PO
 * 2026-11-29): ja "2026/11/29" followed by the weekday character in
 * parentheses, en "2026/11/29 (Sun)". Written here on its own (not imported
 * from src) so a change to the app's formatter cannot also change what the
 * tests expect.
 */
export function dayText(date: string, locale: "ja" | "en" = "ja"): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const names = locale === "en" ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] : ["日", "月", "火", "水", "木", "金", "土"];
  const ymd = date.replaceAll("-", "/");
  return locale === "en" ? `${ymd} (${names[weekday]})` : `${ymd}(${names[weekday]})`;
}

/** `now`'s calendar day in `timeZone` (YYYY-MM-DD). */
export function dayIn(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
}
