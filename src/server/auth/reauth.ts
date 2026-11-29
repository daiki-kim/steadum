import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { HttpError } from "@/server/http/errors";

import { sessionSecret } from "./config";
import { HMAC_DOMAINS } from "./hmac-domains";
import { sessionFromRequest } from "./session";

/**
 * Re-authentication for withdrawal (spec 12.3): a fresh Google sign-in (or,
 * in development, the dev equivalent) yields a token bound to this user and
 * this session, valid for a few minutes. The withdrawal route (B-051,
 * src/server/account/routes.ts) checks it with `verifyReauthToken` against the
 * session it has already read (it also answers resends after the session is
 * gone, which `requireRecentReauth` cannot); other routes that need a recent
 * re-authentication can use `requireRecentReauth`.
 */

export const REAUTH_TTL_SECONDS = 5 * 60;

type Claims = { uid: string; sid: string; exp: number };

const mac = (payload: string) => createHmac("sha256", sessionSecret()).update(`${HMAC_DOMAINS.reauthToken}${payload}`).digest("base64url");

export function issueReauthToken(binding: { userId: string; sessionId: string; now?: number }): { token: string; expiresAt: Date } {
  const exp = Math.floor((binding.now ?? Date.now()) / 1000) + REAUTH_TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({ uid: binding.userId, sid: binding.sessionId, exp } satisfies Claims)).toString("base64url");
  return { token: `${payload}.${mac(payload)}`, expiresAt: new Date(exp * 1000) };
}

/** The claims of a token whose signature checks out (and, unless `anyExpiry`, has not expired), else null. */
function signedClaims(token: unknown, nowMs: number = Date.now(), anyExpiry = false): Claims | null {
  if (typeof token !== "string" || token.length > 1024) return null;
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length > 0) return null;
  const expected = Buffer.from(mac(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let claims: Partial<Claims>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Claims>;
  } catch {
    return null;
  }
  const now = Math.floor(nowMs / 1000);
  if (typeof claims.uid !== "string" || typeof claims.sid !== "string" || typeof claims.exp !== "number") return null;
  if (!anyExpiry && claims.exp <= now) return null;
  return { uid: claims.uid, sid: claims.sid, exp: claims.exp };
}

export function verifyReauthToken(token: unknown, binding: { userId: string; sessionId: string; now?: number }): boolean {
  const claims = signedClaims(token, binding.now);
  return claims !== null && claims.uid === binding.userId && claims.sid === binding.sessionId;
}

/**
 * The user a token was issued to, if this server signed it, expired or not,
 * and without a session to bind it to. Only for answering a resend of a
 * withdrawal whose session the withdrawal itself has already ended (B-051):
 * the expiry limits what a token may authorize, and telling its holder that
 * the account is already gone authorizes nothing.
 */
export function signedReauthTokenUserId(token: unknown): string | null {
  return signedClaims(token, Date.now(), true)?.uid ?? null;
}

export function reauthRequired(): HttpError {
  return new HttpError(403, "reauth_required", "Sign in again to confirm this action.");
}

/** Throws 401 without a session, 403 `reauth_required` unless `token` is a live token for this session. */
export async function requireRecentReauth(request: Request, token: unknown): Promise<void> {
  const session = await sessionFromRequest(request);
  if (session.state !== "active") throw new HttpError(401, "unauthenticated", "Authentication required.");
  if (!verifyReauthToken(token, { userId: session.userId, sessionId: session.sessionId })) throw reauthRequired();
}
