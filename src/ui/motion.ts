"use client";

/*
 * DESIGN.md Motion (DESIGN-2): what leaves the screen stays for --motion-exit so its exit can run
 * (tokens.css; src/ui/style-contract.test.ts keeps the two equal), except under
 * prefers-reduced-motion, where it leaves at once (M7).
 */

import { useCallback, useState, useSyncExternalStore } from "react";

/**
 * DESIGN.md Motion > Moments: the only moments of the expressive tier, in the order of its table (the style
 * contract checks the two agree). Each is drawn by the Moments parts of src/ui; feature code names a moment,
 * never an expressive token.
 */
export const MOMENTS = Object.freeze(["intro-step", "intro-payoff", "first-record", "first-records-complete"] as const);
export type Moment = (typeof MOMENTS)[number];

/** --motion-exit in milliseconds. */
export const MOTION_EXIT_MS = 140;

/** True when the user asked for reduced motion, or when there is no way to ask (then nothing waits). */
export function prefersReducedMotion(): boolean {
  if (typeof globalThis.matchMedia !== "function") return true;
  return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
function onReducedMotionChange(change: () => void): () => void {
  if (typeof globalThis.matchMedia !== "function") return () => {};
  const query = globalThis.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

/**
 * prefersReducedMotion() as React state (M7, MOTION-2): a Moments part asked to play renders its final state
 * instead when this is true. The server and the hydrating render read true, so a part never plays from markup.
 */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(onReducedMotionChange, prefersReducedMotion, () => true);
}

/** One frame at 60Hz: the fallback waits this much past --motion-exit, so a transition that ran is never cut short. */
const FRAME_MS = 17;

/**
 * Calls `done` once an exit has ended: when `surface` (the element that leaves) reports the end of its
 * own transition or animation, or after --motion-exit plus one frame when nothing reports it (no
 * surface given, or no transition ran); at once under reduced motion. Runs `done` at most once and
 * returns a cancel function (for an item that comes back, or a part that unmounts, before it is gone).
 */
export function afterExit(done: () => void, surface?: Element | null): () => void {
  if (prefersReducedMotion()) {
    done();
    return () => {};
  }
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    cancel();
    done();
  };
  const onEnd = (event: Event) => {
    if (event.target === surface) finish();
  };
  const timer = setTimeout(finish, MOTION_EXIT_MS + FRAME_MS);
  surface?.addEventListener("transitionend", onEnd);
  surface?.addEventListener("animationend", onEnd);
  function cancel() {
    clearTimeout(timer);
    surface?.removeEventListener("transitionend", onEnd);
    surface?.removeEventListener("animationend", onEnd);
  }
  return () => {
    settled = true;
    cancel();
  };
}

/**
 * True once `value` has differed from the value of the first render (M6: a state that changes after the
 * user's action animates; the state a part mounts with, on load, a re-fetch or a cache restore, does not).
 */
export function useChangedSinceMount<T>(value: T): boolean {
  const [first] = useState(value);
  const [changed, setChanged] = useState(false);
  if (!changed && !Object.is(value, first)) setChanged(true);
  return changed || !Object.is(value, first);
}

/**
 * Keeps a dialog's last value while it leaves (DESIGN.md Motion): `shown` is `value`, or the last non-null
 * value until the dialog reports `onExited`; `open` is whether `value` is set. A caller that holds a dialog's
 * state as "value or null" renders `shown ? <TheDialog open={open} onExited={onExited} … /> : null`, so the
 * dialog stays mounted for its exit instead of vanishing with the value.
 */
export function useDialogPresence<T>(value: T | null): { shown: T | null; open: boolean; onExited: () => void } {
  const [last, setLast] = useState<T | null>(value);
  if (value !== null && value !== last) setLast(value);
  const onExited = useCallback(() => setLast(null), []);
  return { shown: value ?? last, open: value !== null, onExited };
}
