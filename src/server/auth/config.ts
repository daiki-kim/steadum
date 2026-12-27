/**
 * Authentication settings, read from the environment at request time (never
 * at build time), so one image serves every environment (B-070).
 */

const DEV_SECRET = "steadum-development-session-secret-not-for-production";

export const isProduction = () => process.env.NODE_ENV === "production";

/** `STEADUM_ALLOWED_EMAILS`: comma separated, compared case-insensitively. */
export function parseAllowedEmails(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
}

export const allowedEmails = () => parseAllowedEmails(process.env.STEADUM_ALLOWED_EMAILS);

export function isAllowedEmail(email: string, list: readonly string[] = allowedEmails()): boolean {
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 && list.includes(normalized);
}

/**
 * Why `value` cannot be `STEADUM_ADMIN_EMAIL`, or `null` (INV-2, spec 4.4/16:
 * one admin). Unset or empty means no admin; more than one address is
 * refused, at container start (deploy/container/bootstrap.ts) and on use.
 */
export function adminEmailProblem(value: string | undefined): string | null {
  const list = parseAllowedEmails(value);
  if (list.length > 1) return "STEADUM_ADMIN_EMAIL must hold exactly one address";
  if (list.length === 1 && !/^[^@\s]+@[^@\s]+$/.test(list[0]!)) return "STEADUM_ADMIN_EMAIL is not an email address";
  return null;
}

/** The one admin address (lower case), or `undefined` when none is set. Throws when the setting is invalid. */
export function adminEmail(): string | undefined {
  const value = process.env.STEADUM_ADMIN_EMAIL;
  const problem = adminEmailProblem(value);
  if (problem) throw new Error(problem);
  return parseAllowedEmails(value)[0];
}

/** The OAuth client id: the audience of Google ID tokens, and what the login page initializes GIS with. */
export function googleClientId(): string | undefined {
  const value = process.env.GOOGLE_CLIENT_ID?.trim();
  return value ? value : undefined;
}

/**
 * Development login: only outside production AND with `DEV_LOGIN=1`. Next
 * inlines `NODE_ENV` into the production build, so there this is constant
 * `false` and the dev routes answer 404 whatever `DEV_LOGIN` says.
 */
export function devLoginEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.DEV_LOGIN === "1";
}

/** Values that are documented or committed somewhere, so they are not secret wherever they are used. */
const KNOWN_PLACEHOLDERS = new Set([DEV_SECRET, "replace-through-secret-provisioning"]);

/**
 * 32 bytes as hex (64 digits) or base64 / base64url (43 characters, padding
 * optional). A value made only of hex digits is read as hex: 62 of them are 31 bytes.
 */
const HEX_DIGITS = /^[0-9a-fA-F]+$/;
const HEX_SECRET = /^[0-9a-fA-F]{64,}$/;
const BASE64_SECRET = /^[A-Za-z0-9+/_-]{43,}={0,2}$/;
/** A random 32-byte value virtually never has fewer distinct characters than this; a typed pattern ("aaaa…", "abab…") does. */
const MIN_DISTINCT_CHARACTERS = 10;

/**
 * Why `value` cannot be the production `SESSION_SECRET`, or `null` when it can
 * (SEC-6): at least 32 bytes as hex or base64 (`openssl rand -hex 32`), not a
 * placeholder from deploy/production/env.example or the development constant,
 * and not an obvious pattern. The reason never quotes the value.
 */
export function sessionSecretProblem(value: string | undefined): string | null {
  const secret = value ?? "";
  if (secret === "") return "SESSION_SECRET is not set";
  if (KNOWN_PLACEHOLDERS.has(secret)) return "SESSION_SECRET is a placeholder or the development value";
  if (HEX_DIGITS.test(secret) ? !HEX_SECRET.test(secret) : !BASE64_SECRET.test(secret)) {
    return "SESSION_SECRET must be at least 32 random bytes as hex or base64 (e.g. `openssl rand -hex 32`)";
  }
  if (new Set(secret).size < MIN_DISTINCT_CHARACTERS) return "SESSION_SECRET is not random enough";
  return null;
}

/** Throws (with the reason, never the value) unless `value` is a usable production secret. */
export function assertSessionSecret(value: string | undefined): void {
  const problem = sessionSecretProblem(value);
  if (problem) throw new Error(problem);
}

/**
 * Keys session-token hashes and re-authentication tokens. In production it
 * must pass `sessionSecretProblem` (the container also checks it at start-up,
 * deploy/container/bootstrap.ts); development and tests use a fixed value
 * unless a 32+ character one is set.
 */
export function sessionSecret(): string {
  const value = process.env.SESSION_SECRET ?? "";
  if (isProduction()) {
    assertSessionSecret(value);
    return value;
  }
  return value.length >= 32 ? value : DEV_SECRET;
}
