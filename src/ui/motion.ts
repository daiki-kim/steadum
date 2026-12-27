"use client";

/*
 * DESIGN.md Motion (DESIGN-2): what leaves the screen stays for --motion-exit so its exit can run
 * (tokens.css; src/ui/style-contract.test.ts keeps the two equal), except under
 * prefers-reduced-motion, where it leaves at once (M7).
 */

import { useState } from "react";

/** --motion-exit in milliseconds. */
export const MOTION_EXIT_MS = 140;

/** True when the user asked for reduced motion, or when there is no way to ask (then nothing waits). */
export function prefersReducedMotion(): boolean {
  if (typeof globalThis.matchMedia !== "function") return true;
  return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Calls `done` once an exit transition has had its time: after --motion-exit, or at once under
 * reduced motion. Returns a cancel function (for an item that comes back before it is gone).
 */
export function afterExit(done: () => void): () => void {
  if (prefersReducedMotion()) {
    done();
    return () => {};
  }
  const timer = setTimeout(done, MOTION_EXIT_MS);
  return () => clearTimeout(timer);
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
