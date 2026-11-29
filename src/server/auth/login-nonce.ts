import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { sessionSecret } from "./config";
import { derivedKey, HMAC_DOMAINS } from "./hmac-domains";

/**
 * The nonce of a login's Google sign-in (SEC-6, application review 1.4).
 *
 * Without one, a Google ID token for this app that leaked anywhere (a log, a
 * proxy, another tab's script) could be posted to `/api/v1/auth/login` for
 * about an hour and would start a session. Now the login page asks the server
 * for a nonce (`POST /api/v1/auth/login-nonce`), passes it to
 * `google.accounts.id.initialize({ nonce })`, and Google copies it into the
 * token's `nonce` claim. The login accepts the token only together with the
 * browser's login cookie the nonce was made for.
 *
 * - The login cookie (`__Host-steadum_login`, httpOnly) holds 32 random
 *   bytes. src/proxy.ts sets it when `/login` is opened without one, and the
 *   nonce route sets it when it is missing (and renews its lifetime).
 * - The nonce is `{exp, r}` plus an HMAC over it and the cookie value, keyed
 *   with a key of its own (HKDF from `SESSION_SECRET`, hmac-domains.ts).
 *   The token reveals the nonce, never the cookie, so whoever holds only the
 *   token cannot present a cookie that matches.
 * - It is stateless, like the re-authentication nonce, but there is no
 *   session row yet to make it single-use. A successful login clears the
 *   cookie instead, so the next login works with a new one.
 * - One cookie serves every nonce issued to that browser, so two login tabs,
 *   or React running an effect twice in development, never invalidate each
 *   other's nonce.
 */

/** How long an issued nonce can be used (the time to finish Google's popup), as for re-authentication. */
export const LOGIN_NONCE_TTL_SECONDS = 10 * 60;
/** The login cookie's lifetime; each nonce request renews it. */
export const LOGIN_COOKIE_MAX_AGE_SECONDS = 60 * 60;

/** 32 random bytes, base64url: exactly 43 characters. */
const COOKIE_VALUE = /^[A-Za-z0-9_-]{43}$/;

type NonceClaims = { exp: number; r: string };

export const newLoginCookieValue = () => randomBytes(32).toString("base64url");

export const isLoginCookieValue = (value: string | undefined): value is string => typeof value === "string" && COOKIE_VALUE.test(value);

const mac = (payload: string, cookie: string) =>
  createHmac("sha256", derivedKey(sessionSecret(), "loginNonce")).update(`${HMAC_DOMAINS.loginNonce}${payload}:${cookie}`).digest("base64url");

export function issueLoginNonce(binding: { cookie: string; now?: number }): { nonce: string; expiresAt: Date } {
  const exp = Math.floor((binding.now ?? Date.now()) / 1000) + LOGIN_NONCE_TTL_SECONDS;
  const claims: NonceClaims = { exp, r: randomBytes(16).toString("base64url") };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return { nonce: `${payload}.${mac(payload, binding.cookie)}`, expiresAt: new Date(exp * 1000) };
}

/** True when `nonce` was issued for this login cookie and has not expired. */
export function verifyLoginNonce(nonce: unknown, binding: { cookie: string | undefined; now?: number }): boolean {
  if (!isLoginCookieValue(binding.cookie)) return false;
  if (typeof nonce !== "string" || nonce.length > 512) return false;
  const [payload, signature, ...rest] = nonce.split(".");
  if (!payload || !signature || rest.length > 0) return false;
  const expected = Buffer.from(mac(payload, binding.cookie));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  let claims: Partial<NonceClaims>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<NonceClaims>;
  } catch {
    return false;
  }
  const now = Math.floor((binding.now ?? Date.now()) / 1000);
  return typeof claims.exp === "number" && claims.exp > now;
}
