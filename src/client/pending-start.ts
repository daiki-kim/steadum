"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * A one-shot request to start an empty session, handed from the intro's last step to the Today screen (ONB-4).
 * The intro ends and navigates to Today; Today's first render takes the request once and starts the session
 * itself, so the busy state, a failure and the conflict dialog are Today's own (spec 4.5, 6.4).
 *
 * It lives in this module's memory only: never in the address or in storage, so a direct visit, a reload or
 * another tab never starts a session (GAP-13). It is bound to the navigation the press started: once the app is
 * on any other screen than Today, a request Today has not taken is dropped, so a later visit to Today never starts
 * a session by itself.
 */

/** The screen that takes the request. */
export const PENDING_START_PATH = "/today";

let pending = false;

/** Asks the next Today screen to start an empty session. */
export function requestPendingStart(): void {
  pending = true;
}

/** Whether a start was asked for since the last call; the request is gone once read. */
export function takePendingStart(): boolean {
  const asked = pending;
  pending = false;
  return asked;
}

/** Drops a request Today has not taken once the app shows `pathname`, unless that is Today itself. */
export function dropPendingStartAway(pathname: string): void {
  if (pathname !== PENDING_START_PATH) pending = false;
}

/**
 * Keeps the request to the navigation it started: called where the app shell renders on every screen. Today,
 * inside it, takes the request in its own effect first (a child's effects run before its parent's).
 */
export function useDropPendingStartAway(): void {
  const pathname = usePathname();
  useEffect(() => dropPendingStartAway(pathname), [pathname]);
}
