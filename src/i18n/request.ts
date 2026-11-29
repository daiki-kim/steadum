import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";

import { requestPreferences } from "@/server/profile/preferences";

import { localeCookie, resolveLocale } from "./config";
import { catalogs } from "./messages";
import { resolveRequestTimeZone } from "./time-zone";

/**
 * next-intl request config without i18n routing. The locale is the signed-in
 * user's profile language (B-007: the profile is the source of truth, so it
 * follows the user to a new device or a new sign-in), else the
 * `steadum_locale` cookie (the `/login` screen); the timezone comes from
 * `resolveRequestTimeZone`. Both read the profile once per render.
 */
export default getRequestConfig(async () => {
  const [store, preferences, timeZone] = await Promise.all([cookies(), requestPreferences(), resolveRequestTimeZone()]);
  const locale = preferences?.locale ?? resolveLocale(store.get(localeCookie)?.value);
  return { locale, messages: catalogs[locale], timeZone };
});
