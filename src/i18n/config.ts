/** Locales the UI is translated into (spec 3.2). */
export const locales = ["ja", "en"] as const;

export type Locale = (typeof locales)[number];

export const defaultLocale: Locale = "ja";

/**
 * The locale is not part of the URL (DESIGN.md Navigation and URLs keeps
 * `/today` etc. as the only spelling of each area), so it reaches the server in
 * this cookie. Since B-007 a signed-in user's profile is the source of truth
 * (src/i18n/request.ts) and the cookie is its copy for screens without a
 * session (`/login`), updated by the settings screen when the language changes.
 */
export const localeCookie = "steadum_locale";

export const localeCookieMaxAge = 60 * 60 * 24 * 365;

/** Any value that is not exactly a supported locale falls back to the default. */
export function resolveLocale(value: string | null | undefined): Locale {
  return (locales as readonly string[]).includes(value ?? "") ? (value as Locale) : defaultLocale;
}
