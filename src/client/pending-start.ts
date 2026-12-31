/**
 * A one-shot request to start an empty session, handed from the intro's last step to the Today screen (ONB-4).
 * The intro ends and navigates to Today; Today's first render takes the request once and starts the session
 * itself, so the busy state, a failure and the conflict dialog are Today's own (spec 4.5, 6.4).
 *
 * It lives in this module's memory only: never in the address or in storage, so a direct visit, a reload or
 * another tab never starts a session (GAP-13).
 */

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
