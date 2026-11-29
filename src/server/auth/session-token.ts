import { createHmac, randomBytes } from "node:crypto";

import { HMAC_DOMAINS } from "./hmac-domains";

/**
 * Session tokens. Free of `server-only` and env access so the E2E login
 * helper (tests/e2e/support/login.ts) can mint a session the same way.
 */

/**
 * The session cookie's name in production (SEC-6). The `__Host-` prefix makes
 * the browser accept it only with `Secure`, `Path=/` and no `Domain`, so no
 * subdomain or plain-http page can set or shadow it.
 */
export const SESSION_COOKIE = "__Host-steadum_session";
/**
 * Outside production: no prefix, because development is served over plain
 * http (`make up` on http://localhost:3000, or a phone on the LAN), where a
 * `Secure` cookie is not stored by every browser.
 */
export const DEV_SESSION_COOKIE = "steadum_session";

export const sessionCookieNameFor = (production: boolean) => (production ? SESSION_COOKIE : DEV_SESSION_COOKIE);
export const SESSION_TTL_DAYS = 30;

export const newSessionToken = () => randomBytes(32).toString("base64url");

/** Only this keyed hash is stored, so a database leak does not yield usable cookies. */
export function hashSessionTokenWith(secret: string, token: string): string {
  return createHmac("sha256", secret).update(`${HMAC_DOMAINS.session}${token}`).digest("hex");
}
