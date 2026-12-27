import { isProduction } from "./config";
import { sessionCookieNameFor } from "./session-token";

/**
 * The cookies the server sets. All are httpOnly (no script access) and
 * SameSite=Lax (not sent on cross-site subrequests and form posts). In
 * production they are `__Host-` cookies: Secure, Path=/ and no Domain
 * (SEC-6). Outside production they drop the prefix and `Secure`, since local
 * development runs on plain http.
 */

const attributes = () => `; HttpOnly; SameSite=Lax${isProduction() ? "; Secure" : ""}`;

/** `__Host-steadum_session` in production, `steadum_session` elsewhere. */
export const sessionCookieName = () => sessionCookieNameFor(isProduction());

/**
 * The login-nonce cookie (login-nonce.ts): a random value the login's Google
 * nonce is bound to. `__Host-steadum_login` in production.
 */
export const loginCookieName = () => (isProduction() ? "__Host-steadum_login" : "steadum_login");

/**
 * The invite cookie (INV-2): the invite link's token, carried from the link
 * through Google's sign-in to the login request. `__Host-steadum_invite` in production.
 */
export const inviteCookieName = () => (isProduction() ? "__Host-steadum_invite" : "steadum_invite");

export function sessionCookie(token: string, expiresAt: Date): string {
  return `${sessionCookieName()}=${token}; Path=/; Expires=${expiresAt.toUTCString()}${attributes()}`;
}

export function clearSessionCookie(): string {
  return `${sessionCookieName()}=; Path=/; Max-Age=0${attributes()}`;
}

export function loginCookie(value: string, maxAgeSeconds: number): string {
  return `${loginCookieName()}=${value}; Path=/; Max-Age=${maxAgeSeconds}${attributes()}`;
}

export function clearLoginCookie(): string {
  return `${loginCookieName()}=; Path=/; Max-Age=0${attributes()}`;
}

export function inviteCookie(token: string, maxAgeSeconds: number): string {
  return `${inviteCookieName()}=${token}; Path=/; Max-Age=${maxAgeSeconds}${attributes()}`;
}

export function clearInviteCookie(): string {
  return `${inviteCookieName()}=; Path=/; Max-Age=0${attributes()}`;
}

/** The value of cookie `name` from a `Cookie` request header; an empty value counts as none. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    return value === "" ? undefined : value;
  }
  return undefined;
}

/** The session token from a `Cookie` request header. */
export const readSessionCookie = (header: string | null | undefined) => readCookie(header, sessionCookieName());

export const readLoginCookie = (header: string | null | undefined) => readCookie(header, loginCookieName());

export const readInviteCookie = (header: string | null | undefined) => readCookie(header, inviteCookieName());
