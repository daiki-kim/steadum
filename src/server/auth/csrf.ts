import { HttpError } from "@/server/http/errors";

/**
 * CSRF defence for `/api/v1`: every request that is not GET/HEAD must carry
 * an `Origin` whose host is the host it was sent to. Browsers always send
 * `Origin` on such requests, and a cross-site page cannot forge it. This
 * covers body-less POSTs, which the JSON media-type check (415) cannot.
 *
 * Signed-in routes run it in `sessionAuth`; public routes (login) are covered
 * by `src/proxy.ts`, and the login route checks again itself.
 */

export const needsOriginCheck = (method: string) => !["GET", "HEAD"].includes(method.toUpperCase());

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Schemes an Origin may use: https only in production (behind Caddy), except
 * on loopback hosts, where the E2E suite runs the production build over http;
 * http or https in development.
 */
function schemeAllowed(origin: URL): boolean {
  if (origin.protocol === "https:") return true;
  if (origin.protocol !== "http:") return false;
  return process.env.NODE_ENV !== "production" || LOOPBACK.has(origin.hostname.toLowerCase());
}

export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;
  const host = request.headers.get("host") ?? new URL(request.url).host;
  try {
    const url = new URL(origin);
    return schemeAllowed(url) && url.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function csrfFailed(): HttpError {
  return new HttpError(403, "csrf_failed", "The request origin is not allowed.");
}

export function assertSameOrigin(request: Request): void {
  if (needsOriginCheck(request.method) && !isSameOriginRequest(request)) throw csrfFailed();
}
