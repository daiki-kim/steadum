import { createHmac, randomBytes } from "node:crypto";

import { sessionSecret } from "./config";
import { derivedKey, HMAC_DOMAINS } from "./hmac-domains";

/**
 * Invite link tokens (spec 4.4, INV-2): 32 random bytes (256 bits) as
 * base64url, 43 characters. Only the keyed hash is stored (`invites.token_hash`),
 * so the database alone does not yield a usable link.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const newInviteToken = () => randomBytes(32).toString("base64url");

/** Whether `value` has the shape of an invite token (says nothing about whether it exists). */
export const isInviteTokenShape = (value: unknown): value is string => typeof value === "string" && TOKEN_PATTERN.test(value);

export function hashInviteToken(token: string): string {
  return createHmac("sha256", derivedKey(sessionSecret(), "inviteToken")).update(`${HMAC_DOMAINS.inviteToken}${token}`).digest("hex");
}

/**
 * How long the browser keeps the token after opening the link (the invite
 * cookie, cookie.ts): long enough to pick a Google account, while the invite
 * itself stays valid for its 7 days and the link can be opened again.
 */
export const INVITE_COOKIE_MAX_AGE_SECONDS = 60 * 60;

/** Path of the invite link for `token` (`GET` sets the invite cookie and redirects to /login). */
export const invitePath = (token: string) => `/api/v1/auth/invite/${token}`;
