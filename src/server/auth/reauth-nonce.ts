import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { sessionSecret } from "./config";
import { CLOCK_SKEW_SECONDS } from "./google";
import { derivedKey, HMAC_DOMAINS } from "./hmac-domains";

/**
 * Freshness of the Google sign-in behind a re-authentication (spec 12.3).
 *
 * A Google ID token the browser already holds (from the login, say) must not
 * re-authenticate: the token's `iat` must be recent, and it must carry a nonce
 * this server issued for this session (`POST /api/v1/auth/reauth-nonce`, passed
 * to `google.accounts.id.initialize({ nonce })`, which Google copies into the
 * token's `nonce` claim).
 *
 * The nonce is stateless: `{sid, exp, r}` signed with `SESSION_SECRET` together
 * with the session's current `reauthenticated_at`. A successful
 * re-authentication moves `reauthenticated_at`, so every nonce issued before it
 * stops verifying — each nonce works at most once. The route reads the session
 * row `FOR UPDATE`, so two simultaneous uses cannot both see the old value.
 */

/** How old the Google sign-in (`iat`) may be when it reaches the server. */
export const REAUTH_MAX_SIGN_IN_AGE_SECONDS = 5 * 60;
/** How long an issued nonce can be used (the time to finish Google's sign-in popup). */
export const REAUTH_NONCE_TTL_SECONDS = 10 * 60;

type NonceClaims = { sid: string; exp: number; r: string };

type Binding = { sessionId: string; reauthenticatedAt: Date | null; now?: number };

/** Keyed with a key of its own (HKDF from `SESSION_SECRET`), not the secret itself: see hmac-domains.ts. */
const mac = (payload: string, reauthenticatedAt: Date | null) =>
  createHmac("sha256", derivedKey(sessionSecret(), "reauthNonce"))
    .update(`${HMAC_DOMAINS.reauthNonce}${payload}:${reauthenticatedAt ? reauthenticatedAt.getTime() : "none"}`)
    .digest("base64url");

export function issueReauthNonce(binding: Binding): { nonce: string; expiresAt: Date } {
  const exp = Math.floor((binding.now ?? Date.now()) / 1000) + REAUTH_NONCE_TTL_SECONDS;
  const claims: NonceClaims = { sid: binding.sessionId, exp, r: randomBytes(16).toString("base64url") };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return { nonce: `${payload}.${mac(payload, binding.reauthenticatedAt)}`, expiresAt: new Date(exp * 1000) };
}

/** True when `nonce` was issued for this session since its last re-authentication and has not expired. */
export function verifyReauthNonce(nonce: unknown, binding: Binding): boolean {
  if (typeof nonce !== "string" || nonce.length > 512) return false;
  const [payload, signature, ...rest] = nonce.split(".");
  if (!payload || !signature || rest.length > 0) return false;
  const expected = Buffer.from(mac(payload, binding.reauthenticatedAt));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  let claims: Partial<NonceClaims>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<NonceClaims>;
  } catch {
    return false;
  }
  const now = Math.floor((binding.now ?? Date.now()) / 1000);
  return claims.sid === binding.sessionId && typeof claims.exp === "number" && claims.exp > now;
}

/**
 * True when the Google sign-in happened at most `REAUTH_MAX_SIGN_IN_AGE_SECONDS`
 * ago, allowing Google's clock to be up to `CLOCK_SKEW_SECONDS` ahead. A token
 * without `iat` is not fresh.
 */
export function isFreshSignIn(iat: number | null, nowMs: number = Date.now()): boolean {
  if (iat === null) return false;
  const now = Math.floor(nowMs / 1000);
  return iat >= now - REAUTH_MAX_SIGN_IN_AGE_SECONDS && iat <= now + CLOCK_SKEW_SECONDS;
}
