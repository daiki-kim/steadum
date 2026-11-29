import "server-only";

import { eq } from "drizzle-orm";
import { cache } from "react";

import { pageSessionToken } from "@/server/auth/page-session";
import { resolveSessionToken } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { profiles } from "@/server/db/schema";
import { DEFAULT_TIME_ZONE, type ProfileLocale } from "@/shared/profile";
import { safeError } from "@/server/http";
import { normalizeTimeZone } from "@/shared/time";

export type RequestPreferences = { locale: ProfileLocale; timeZone: string };

/**
 * The language and time zone of the user a session cookie token belongs to
 * (spec 3.2, 4.3): the profile is their source of truth. `null` without a live
 * session (the `/login` screen), so the caller falls back to the locale cookie.
 * A stored zone Intl cannot use falls back to the default instead of throwing
 * out of every date format.
 */
export async function preferencesForToken(token: string | undefined): Promise<RequestPreferences | null> {
  const session = await resolveSessionToken(token);
  if (session.state !== "active") return null;
  const [row] = await getDb()
    .select({ locale: profiles.locale, timezone: profiles.timezone })
    .from(profiles)
    .where(eq(profiles.ownerId, session.userId));
  if (!row) return { locale: "ja", timeZone: DEFAULT_TIME_ZONE };
  return { locale: row.locale, timeZone: normalizeTimeZone(row.timezone) ?? DEFAULT_TIME_ZONE };
}

/**
 * `preferencesForToken` for the current page request, once per render. A
 * database outage is not an error here: the `(app)` layout already shows the
 * page-level error, and `/login` must still open, so it answers `null`.
 */
export const requestPreferences = cache(async (): Promise<RequestPreferences | null> => {
  const token = await pageSessionToken();
  try {
    return await preferencesForToken(token);
  } catch (error) {
    console.error("[profile] preferences lookup failed", safeError(error));
    return null;
  }
});
