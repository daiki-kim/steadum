"use client";

import { ApiError, apiFetch } from "@/client/api";

/**
 * The admin API answers 404 to anyone but a live admin session (INV-2), and an
 * invite is never deleted while its row is on screen, so a 404 (or a 401) from it
 * usually means this tab lost the session or the admin rights. Asks the session
 * which: signed out or expired → the login screen (asking to sign in again);
 * signed in but no longer the admin → reload, which the gate answers with the
 * not-found page. Resolves `false` when this is still the admin (the invite
 * itself is gone: it was deleted with the account that used it) or the
 * session could not be asked.
 */
export async function leaveIfAccessLost(): Promise<boolean> {
  try {
    const { data } = await apiFetch<{ user: { isAdmin: boolean } }>({ method: "GET", path: "/api/v1/auth/session" });
    if (data.user.isAdmin) return false;
    window.location.reload();
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.kind === "unauthenticated") {
      // A full load, so the login screen starts clean (no signed-in cache in memory).
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login?reason=expired");
      return true;
    }
    return false;
  }
}

/** A refusal of the admin API that may mean the session or the admin rights are gone. */
export function mayBeAccessLost(error: unknown): boolean {
  return error instanceof ApiError && (error.kind === "not_found" || error.kind === "unauthenticated");
}
