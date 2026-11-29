import { normalizeTimeZone } from "@/shared/time";

/** The `profiles.timezone` default, used before a profile exists. */
export const DEFAULT_TIME_ZONE = "Asia/Tokyo";

let offered: readonly string[] | undefined;
let offeredSet: ReadonlySet<string> | undefined;

/**
 * The time zones the settings screen offers and the API accepts (spec 3.2):
 * `Intl.supportedValuesOf("timeZone")` normalized by `normalizeTimeZone`, plus
 * `UTC` (which Node's ICU leaves out of that list), sorted by name. The API
 * checks membership in this list rather than trusting `isValidTimeZone`, whose
 * alias heuristic accepts names the select never shows.
 *
 * The list depends on the runtime's ICU, so the screen receives it from the
 * server instead of computing its own in the browser.
 */
export function offeredTimeZones(): readonly string[] {
  if (!offered) {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
    const names = [...(intl.supportedValuesOf?.("timeZone") ?? []), "UTC", DEFAULT_TIME_ZONE];
    const normalized = names.map((name) => normalizeTimeZone(name)).filter((name): name is string => name !== null);
    offered = [...new Set(normalized)].sort();
    offeredSet = new Set(offered);
  }
  return offered;
}

export function isOfferedTimeZone(value: string): boolean {
  offeredTimeZones();
  return offeredSet!.has(value);
}

/** `UTC+09:00`, `UTC-04:00`, `UTC+00:00`: the offset of `zone` at `now`. */
export function utcOffsetLabel(zone: string, now: Date = new Date()): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value;
  const offset = part?.replace(/^GMT/, "").replace("−", "-") ?? "";
  return `UTC${offset === "" ? "+00:00" : offset}`;
}

export type TimeZoneChoice = { value: string; label: string };

/** Every offered zone with its offset at `now`, for the settings select. */
export function timeZoneChoices(now: Date = new Date()): TimeZoneChoice[] {
  return offeredTimeZones().map((value) => ({ value, label: `${value} (${utcOffsetLabel(value, now)})` }));
}
