import { NextResponse, type NextRequest } from "next/server";

import { loginCookie, loginCookieName, sessionCookieName } from "@/server/auth/cookie";
import { csrfFailed, isSameOriginRequest, needsOriginCheck } from "@/server/auth/csrf";
import { LOGIN_COOKIE_MAX_AGE_SECONDS, newLoginCookieValue } from "@/server/auth/login-nonce";

/** The five app areas, which need a session cookie. */
const AREA_PREFIXES = ["/today", "/workouts", "/meals", "/progress", "/settings"];

const inArea = (pathname: string) => AREA_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

/**
 * Google Identity Services (src/client/google-identity.ts): its client script,
 * its stylesheet, and the button / One Tap iframe and the requests it makes,
 * all under accounts.google.com/gsi/ (Google's documented CSP for GIS). No
 * other external origin is allowed.
 */
const GIS_SCRIPT = "https://accounts.google.com/gsi/client";
const GIS_STYLE = "https://accounts.google.com/gsi/style";
const GIS_PATH = "https://accounts.google.com/gsi/";

/** 128 random bits, base64 (a fresh one per page request). */
function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/**
 * The page CSP (SEC-4), enforced.
 *
 * - Scripts: only those carrying this request's nonce (Next.js puts it on its
 *   own scripts during the dynamic render) and the scripts they insert
 *   (`'strict-dynamic'`, which is how the GIS script is loaded). `'self'` and
 *   the GIS URL are fallbacks for browsers without `'strict-dynamic'`.
 *   Development adds `'unsafe-eval'`, which React uses for its error stacks.
 * - Styles: stylesheets and `<style>` elements by the same nonce (Next.js puts
 *   it on its own) or from GIS. `style` attributes are allowed
 *   (`style-src-attr 'unsafe-inline'`): React renders chart and bar sizes as
 *   attributes, and an attribute cannot hold the selectors that CSS-based data
 *   theft needs; see the design decisions. Development allows any
 *   `<style>` instead of the nonce: the dev runtime (HMR, error overlay)
 *   inserts style elements without it.
 */
export function contentSecurityPolicy(nonce: string, dev = process.env.NODE_ENV === "development"): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${GIS_SCRIPT}${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`} ${GIS_STYLE}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${GIS_PATH}`,
    `frame-src ${GIS_PATH}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

/**
 * Runs before routing (Next 16 `proxy`, formerly `middleware`):
 *
 * - `/api/v1/*`: the CSRF Origin check for every method but GET/HEAD. This is
 *   what protects public routes (login), which have no `AuthResolver`; signed-in
 *   routes check again in `sessionAuth`.
 * - The five app areas: no session cookie → `/login`. Only the cookie's presence
 *   is checked here; the `(app)` layout validates the session against the
 *   database and sends a stale cookie to `/login?reason=expired`.
 * - Every page: the nonce-based Content-Security-Policy. The nonce reaches
 *   the render in the request's `Content-Security-Policy` header, which
 *   Next.js parses to put the nonce on its own scripts and styles; the root
 *   layout renders per request. Nothing else reads the nonce.
 * - `/login`: the login cookie the Google nonce is bound to
 *   (src/server/auth/login-nonce.ts), when the browser has none. Set here,
 *   with the page, so the page's own nonce requests (two at once when React
 *   runs an effect twice in development) all find the same cookie.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith("/api/")) {
    if (needsOriginCheck(request.method) && !isSameOriginRequest(request)) {
      return NextResponse.json(csrfFailed().toBody(), { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.next();
  }
  if (inArea(pathname) && !request.cookies.get(sessionCookieName())?.value) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  const nonce = newNonce();
  const policy = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  if (pathname === "/login" && !request.cookies.get(loginCookieName())?.value) {
    response.headers.append("Set-Cookie", loginCookie(newLoginCookieValue(), LOGIN_COOKIE_MAX_AGE_SECONDS));
  }
  return response;
}

export const config = {
  // Everything but the build's static files and the four icon files
  // (src/app/favicon.ico, icon.svg, icon.png, apple-icon.png), which have no
  // CSP to apply. Only those exact paths: any other `/icon.*` is a 404 page,
  // which gets the policy like every page.
  matcher: ["/((?!_next/static|_next/image|(?:favicon\\.ico|icon\\.svg|icon\\.png|apple-icon\\.png)$).*)"],
};
