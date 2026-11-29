import "server-only";

import { cookies } from "next/headers";

import { safeError } from "@/server/http";

import { sessionCookieName } from "./cookie";
import { resolveSessionToken, type SessionState } from "./session";

/** The session cookie of the current page request. Reading it makes the route dynamic. */
export async function pageSessionToken(): Promise<string | undefined> {
  const store = await cookies();
  return store.get(sessionCookieName())?.value || undefined;
}

/**
 * The session of the current page request (Server Components / layouts).
 * `unavailable` when the database could not be asked. The cookie is read
 * before the guarded part, so Next's own control-flow errors (dynamic usage
 * during build) are never mistaken for an outage.
 */
export async function getPageSession(): Promise<SessionState | { state: "unavailable" }> {
  const token = await pageSessionToken();
  try {
    return await resolveSessionToken(token);
  } catch (error) {
    console.error("[auth] session check failed", safeError(error));
    return { state: "unavailable" };
  }
}

/** Where an unauthenticated page goes: `/login`, with `?reason=expired` when a stale cookie was sent. */
export function loginPathFor(session: { state: string }): string {
  return session.state === "expired" ? "/login?reason=expired" : "/login";
}
