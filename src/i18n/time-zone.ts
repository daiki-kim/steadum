import { requestPreferences } from "@/server/profile/preferences";
import { DEFAULT_TIME_ZONE } from "@/shared/profile";

/** Used when no signed-in profile names one (`/login`, or the database is unreachable). */
export const defaultTimeZone = DEFAULT_TIME_ZONE;

/**
 * The timezone next-intl formats in for this request (spec 3.2): the signed-in
 * user's profile setting (B-007), else the default.
 */
export async function resolveRequestTimeZone(): Promise<string> {
  return (await requestPreferences())?.timeZone ?? defaultTimeZone;
}
