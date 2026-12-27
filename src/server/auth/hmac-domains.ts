import { hkdfSync } from "node:crypto";

/**
 * Every MAC made from `SESSION_SECRET`, in one place. Each use puts its own
 * prefix before the data, and no prefix is the start of another
 * (tests/unit/auth/hmac-domains.test.ts), so a MAC made for one use never
 * verifies as another. Free of `server-only` and env access, like
 * session-token.ts, so the E2E helpers can mint values the same way.
 *
 * `session` and `reauthToken` key the HMAC with the secret itself (changing
 * that would end every session and live token). Uses added later also get a
 * key of their own derived with HKDF, so they do not depend on the prefixes alone.
 */
export const HMAC_DOMAINS = {
  /** auth_sessions.token_hash (session-token.ts). */
  session: "session:",
  /** The re-authentication token for withdrawal (reauth.ts). */
  reauthToken: "reauth:",
  /** The re-authentication nonce for Google's sign-in (reauth-nonce.ts). */
  reauthNonce: "reauth-nonce:",
  /** The login nonce for Google's sign-in, bound to the login cookie (login-nonce.ts). */
  loginNonce: "login-nonce:",
  /** invites.token_hash, the stored form of an invite link's token (invite-token.ts). */
  inviteToken: "invite:",
} as const;

export type HmacDomain = keyof typeof HMAC_DOMAINS;

/** A 32-byte key for `domain` alone, derived from the secret (HKDF-SHA256). */
export function derivedKey(secret: string, domain: Exclude<HmacDomain, "session" | "reauthToken">): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "steadum hmac", `steadum/${domain}/v1`, 32));
}
