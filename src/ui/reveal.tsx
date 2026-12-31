"use client";

import type { HTMLAttributes, ReactNode } from "react";

import { usePrefersReducedMotion } from "./motion";

export type RevealProps = HTMLAttributes<HTMLDivElement> & {
  /** Reveals the children once (a moment's trigger only, Moments E1); without it they are at rest. */
  play?: boolean;
  children: ReactNode;
};

/**
 * Reveal (DESIGN.md Motion > Moments, E1): its children arrive in order, each from opacity 0 and 8px below over
 * --motion-reveal on --ease-emphasized, 40ms (--motion-stagger) apart; the fourth child and any after it share the
 * last delay, so the stagger stops at 3 × 40ms = 120ms. The frames are the CSS of .ui-reveal; at rest without `play` and
 * under reduced motion (M7). The wrapper sets no layout of its own: the caller's class lays the children out.
 */
export function Reveal({ play = false, className, children, ...rest }: RevealProps) {
  const reduce = usePrefersReducedMotion();
  return (
    <div {...rest} className={className ? `ui-reveal ${className}` : "ui-reveal"} data-play={play && !reduce ? "" : undefined}>
      {children}
    </div>
  );
}
