/**
 * Timing of a server-issued Google nonce on this device: the login's
 * (`POST /api/v1/auth/login-nonce`) and the re-authentication's
 * (`POST /api/v1/auth/reauth-nonce`). Both reply with `expiresInSeconds`, and
 * the button on screen is set up again with a new nonce shortly before the old
 * one expires, so it never carries a stale one.
 */

/** A nonce is replaced this long before it expires. */
export const NONCE_REFRESH_MARGIN_MS = 60_000;
/** A nonce reply without a numeric `expiresInSeconds` is taken as valid this long (the servers' default), not as already stale. */
export const DEFAULT_NONCE_VALID_SECONDS = 600;

/** When a nonce arrived on this device, by both clocks. */
export type ReceivedAt = { mono: number; wall: number };

export const receivedNow = (): ReceivedAt => ({ mono: performance.now(), wall: Date.now() });

/**
 * Time since `since`, by the larger of the monotonic clock's and this device's
 * wall clock's differences. A sleeping PC or an iOS page in the background may
 * stop the first; the second may be set back. Each is a difference of one
 * clock, so a wall clock that is off by a fixed amount cancels out.
 */
export const elapsedSince = (since: ReceivedAt) => Math.max(performance.now() - since.mono, Date.now() - since.wall);

export const validSecondsOf = (expiresInSeconds: unknown) =>
  typeof expiresInSeconds === "number" && Number.isFinite(expiresInSeconds) ? expiresInSeconds : DEFAULT_NONCE_VALID_SECONDS;

/**
 * Calls `onDue` once the nonce received at `receivedAt` is within
 * `NONCE_REFRESH_MARGIN_MS` of expiring. `onDue` returns false to be asked
 * again later (it could not refresh yet). A timer counts down, and coming
 * back to the page (visible again, restored from the back/forward cache,
 * focused) checks the time again, since a sleep or the background may have
 * held the timer back. After `onDue` returns true it is not called again.
 * Returns the function that stops watching.
 */
export function watchNonceExpiry(receivedAt: ReceivedAt, expiresInSeconds: unknown, onDue: () => boolean): () => void {
  const refreshAfterMs = Math.max(validSecondsOf(expiresInSeconds) * 1000 - NONCE_REFRESH_MARGIN_MS, 1000);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const check = () => {
    if (stopped || elapsedSince(receivedAt) < refreshAfterMs || !onDue()) return false;
    stopped = true;
    return true;
  };
  const schedule = () => {
    clearTimeout(timer);
    if (stopped) return;
    // Already due but `onDue` declined: asked again a second later, not in a busy loop.
    timer = setTimeout(() => {
      if (!check()) schedule();
    }, Math.max(refreshAfterMs - elapsedSince(receivedAt), 1000));
  };
  const onBack = () => {
    if (document.visibilityState === "visible" && !check()) schedule();
  };
  schedule();
  document.addEventListener("visibilitychange", onBack);
  window.addEventListener("pageshow", onBack);
  window.addEventListener("focus", onBack);
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onBack);
    window.removeEventListener("pageshow", onBack);
    window.removeEventListener("focus", onBack);
  };
}
