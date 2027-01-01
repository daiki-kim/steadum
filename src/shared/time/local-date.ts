/**
 * Local-date helpers shared by server and client.
 *
 * A "local date" is a calendar date string `YYYY-MM-DD` in the user's time
 * zone (spec §3.2). Only `Intl` is used, so these run in Node and browsers.
 */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export type WeekStart = 0 | 1;

/** Formatters keyed by canonical zone name only, so the cache is bounded by the zone database. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function createFormatter(timeZone: string): Intl.DateTimeFormat {
  // Throws RangeError for an unknown time zone.
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** Fixed UTC offsets (`+09:00`, `-0500`, U+2212 minus) are not region zones. */
const OFFSET_ZONE = /^[+\-\u2212]/;

/**
 * One path segment of a correctly cased IANA name (`Asia`, `Kolkata`,
 * `Ho_Chi_Minh`, `Port-au-Prince`, `Dar_es_Salaam`). Rejects `asia`, `KOLKATA`.
 */
const IANA_SEGMENT = /^[A-Z][a-z]+(?:[_-][A-Za-z][a-z]*)*$/;

type ZoneInfo = { canonical: string; valid: boolean };

/**
 * Valid inputs seen so far -> Intl's canonical name. Invalid inputs are not
 * cached, and the map stops growing at `MAX_ZONE_CACHE` entries.
 */
const zoneCache = new Map<string, ZoneInfo>();
const MAX_ZONE_CACHE = 1024;

let supportedZones: Set<string> | undefined;

function isSupportedZone(tz: string): boolean {
  if (!supportedZones) {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
    supportedZones = new Set(intl.supportedValuesOf?.("timeZone") ?? []);
  }
  return supportedZones.has(tz);
}

function zoneInfo(tz: string): ZoneInfo | null {
  if (typeof tz !== "string" || tz === "" || OFFSET_ZONE.test(tz)) return null;
  const cached = zoneCache.get(tz);
  if (cached) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = createFormatter(tz);
  } catch {
    return null;
  }
  const canonical = formatter.resolvedOptions().timeZone;
  if (OFFSET_ZONE.test(canonical)) return null;
  // ICU may resolve a current IANA name to a legacy one (Asia/Kolkata ->
  // Asia/Calcutta), so exact equality with `canonical` is not required: a
  // correctly cased name that Intl accepts is valid as written.
  const valid =
    tz === canonical ||
    isSupportedZone(tz) ||
    (tz.toLowerCase() !== canonical.toLowerCase() && tz.split("/").every((segment) => IANA_SEGMENT.test(segment)));
  const info = { canonical, valid };
  if (!formatters.has(canonical)) formatters.set(canonical, canonical === tz ? formatter : createFormatter(canonical));
  if (zoneCache.size < MAX_ZONE_CACHE) zoneCache.set(tz, info);
  return info;
}

/**
 * The time-zone name to store for `tz`, or null for an unknown zone or a
 * fixed offset. A valid name (see `isValidTimeZone`) is returned as written,
 * so current IANA names such as `Asia/Kolkata` are kept; anything else
 * (wrong casing, `US/*`-style aliases) becomes Intl's canonical name.
 */
export function normalizeTimeZone(tz: string): string | null {
  const info = zoneInfo(tz);
  if (!info) return null;
  return info.valid ? tz : info.canonical;
}

function formatterFor(tz: string): Intl.DateTimeFormat {
  const info = zoneInfo(tz);
  if (!info) throw new RangeError(`Invalid time zone: ${tz}`);
  return formatters.get(info.canonical)!;
}

type WallClock = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function wallClock(instant: Date, tz: string): WallClock {
  const values: Record<string, number> = {};
  for (const part of formatterFor(tz).formatToParts(instant)) {
    if (part.type !== "literal") values[part.type] = Number(part.value);
  }
  return {
    year: values.year!,
    month: values.month!,
    day: values.day!,
    hour: values.hour!,
    minute: values.minute!,
    second: values.second!,
  };
}

/** UTC offset of `tz` at `instant`, in milliseconds (wall clock minus UTC). */
function offsetAt(instantMs: number, tz: string): number {
  const w = wallClock(new Date(instantMs), tz);
  const wallMs = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const truncated = instantMs - (((instantMs % 1000) + 1000) % 1000);
  return wallMs - truncated;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

function formatUtcDate(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

/** Midnight UTC of the calendar date, used for pure calendar arithmetic. */
function parseDate(date: string): number {
  if (!isValidLocalDate(date)) throw new RangeError(`Invalid local date: ${date}`);
  const [, y, m, d] = DATE_PATTERN.exec(date)!;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
}

export function isValidLocalDate(s: string): boolean {
  const match = DATE_PATTERN.exec(s);
  if (!match) return false;
  const [, y, m, d] = match;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d));
  return formatUtcDate(ms) === s;
}

/**
 * True when `tz` is a zone Intl accepts, written in correct IANA casing, and
 * not a fixed offset: Intl's canonical name, a name in
 * `Intl.supportedValuesOf("timeZone")`, or a correctly cased alias such as
 * `Asia/Kolkata`. `normalizeTimeZone(tz) === tz` holds exactly for these.
 */
export function isValidTimeZone(tz: string): boolean {
  return zoneInfo(tz)?.valid ?? false;
}

/**
 * The local date of `instant` in `tz`. Throws RangeError for an unknown zone
 * or fixed offset; validate user input with `isValidTimeZone` first.
 */
export function toLocalDate(instant: Date, tz: string): string {
  const w = wallClock(instant, tz);
  return `${pad(w.year, 4)}-${pad(w.month, 2)}-${pad(w.day, 2)}`;
}

/** Today's local date in `tz`. Throws RangeError like `toLocalDate`. */
export function todayIn(tz: string, now: Date = new Date()): string {
  return toLocalDate(now, tz);
}

/**
 * `date` shifted by `n` calendar days. Throws RangeError for an invalid date
 * (validate with `isValidLocalDate` first), a non-integer `n`, or a result
 * outside the dates `isValidLocalDate` accepts (years 0100-9999).
 */
export function addDays(date: string, n: number): string {
  if (!Number.isInteger(n)) throw new RangeError(`Day count must be an integer: ${n}`);
  const ms = parseDate(date) + n * DAY_MS;
  const result = Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? formatUtcDate(ms) : "";
  if (!isValidLocalDate(result)) throw new RangeError(`Date out of range: ${date} + ${n} days`);
  return result;
}

/**
 * Negative if `a` is before `b`, zero if equal, positive if after. Throws
 * RangeError for an invalid date; validate with `isValidLocalDate` first.
 */
export function compareDate(a: string, b: string): number {
  return Math.sign(parseDate(a) - parseDate(b));
}

/**
 * True when `date` is after today in `tz`. Throws RangeError for an invalid
 * date or zone; validate with `isValidLocalDate` / `isValidTimeZone` first.
 */
export function isFutureLocalDate(date: string, tz: string, now: Date = new Date()): boolean {
  return compareDate(date, todayIn(tz, now)) > 0;
}

/** First instant whose local date in `tz` is `date`. */
function startOfLocalDay(date: string, tz: string): number {
  const wallMidnight = parseDate(date);
  // Offsets just before and after a possible transition around midnight.
  const candidates = new Set<number>();
  for (const probe of [wallMidnight - DAY_MS, wallMidnight, wallMidnight + DAY_MS]) {
    candidates.add(wallMidnight - offsetAt(probe, tz));
  }
  const sorted = [...candidates].sort((a, b) => a - b);
  for (const candidate of sorted) {
    if (toLocalDate(new Date(candidate), tz) === date) return candidate;
  }
  // Local midnight does not exist (skipped by DST): the day starts at the
  // transition, which lies between the candidates. Search for it.
  let lo = sorted[0]!;
  let hi = sorted.at(-1)!;
  while (toLocalDate(new Date(hi), tz) < date) hi += 60 * 60 * 1000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (toLocalDate(new Date(mid), tz) < date) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * The instants covered by `date` in `tz`, as the half-open range [start, end).
 * Throws RangeError for an invalid date or zone; validate with
 * `isValidLocalDate` / `isValidTimeZone` first.
 */
export function localDayRange(date: string, tz: string): { start: Date; end: Date } {
  return {
    start: new Date(startOfLocalDay(date, tz)),
    end: new Date(startOfLocalDay(addDays(date, 1), tz)),
  };
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/**
 * The instant of the wall-clock `time` ("HH:MM" or "HH:MM:SS") on local date
 * `date` in `tz` (WK-6: a session's 開始 in the user's time-zone setting).
 * A time skipped by a DST change moves forward by the gap (02:30 on New
 * York's spring-forward day is 03:30 EDT); a time that occurs twice is the
 * earlier instant. Throws RangeError for an invalid date, time or zone.
 */
export function localDateTimeToInstant(date: string, time: string, tz: string): Date {
  const match = TIME_PATTERN.exec(time);
  if (!match) throw new RangeError(`Invalid local time: ${time}`);
  const wall = parseDate(date) + (Number(match[1]) * 60 + Number(match[2])) * 60 * 1000 + Number(match[3] ?? 0) * 1000;
  // The offsets in force a day before and after cover both sides of any transition near `wall`.
  const candidates = [...new Set([wall - DAY_MS, wall, wall + DAY_MS].map((probe) => wall - offsetAt(probe, tz)))].sort((a, b) => a - b);
  const matching = candidates.filter((instant) => instant + offsetAt(instant, tz) === wall);
  // In a gap no offset gives `wall` back; the earlier offset lands after the gap (the latest candidate).
  return new Date(matching[0] ?? candidates.at(-1)!);
}

/** The "HH:MM" wall clock of `instant` in `tz` ("HH:MM:SS" with `withSeconds`). Throws RangeError for an unknown zone. */
export function localTimeOf(instant: Date, tz: string, withSeconds = false): string {
  const w = wallClock(instant, tz);
  return `${pad(w.hour, 2)}:${pad(w.minute, 2)}${withSeconds ? `:${pad(w.second, 2)}` : ""}`;
}

/**
 * The 53 calendar weeks ending with the week that contains `today`, oldest
 * first. Each week starts on `weekStart` (0 = Sunday, 1 = Monday); the last
 * week stops at `today`. Throws RangeError for an invalid date (validate with
 * `isValidLocalDate` first) or a `weekStart` other than 0 or 1.
 */
export function last53Weeks(today: string, weekStart: WeekStart = 0): string[][] {
  if (weekStart !== 0 && weekStart !== 1) throw new RangeError(`Invalid week start: ${String(weekStart)}`);
  const todayMs = parseDate(today);
  const dayOfWeek = new Date(todayMs).getUTCDay();
  const lastWeekStart = todayMs - ((dayOfWeek - weekStart + 7) % 7) * DAY_MS;
  const firstWeekStart = lastWeekStart - 52 * 7 * DAY_MS;

  const weeks: string[][] = [];
  for (let w = 0; w < 53; w++) {
    const week: string[] = [];
    for (let d = 0; d < 7; d++) {
      const ms = firstWeekStart + (w * 7 + d) * DAY_MS;
      if (ms > todayMs) break;
      week.push(formatUtcDate(ms));
    }
    weeks.push(week);
  }
  return weeks;
}
