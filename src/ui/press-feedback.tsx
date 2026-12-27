"use client";

import { useEffect } from "react";

const noop = () => {};

/**
 * DESIGN.md Motion M8 (DESIGN-3): iOS Safari applies `:active` on touch only when the document listens
 * for touchstart, so one passive listener lets the press states show. Mounted once, in the root layout.
 */
export function PressFeedback() {
  useEffect(() => {
    document.addEventListener("touchstart", noop, { passive: true });
    return () => document.removeEventListener("touchstart", noop);
  }, []);
  return null;
}
