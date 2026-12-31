"use client";

import { usePrefersReducedMotion } from "./motion";

export type PulseLineProps = {
  /** Its length in px: 120 on its own (from the text start), a map's width under a map. */
  width?: number;
  /** Where the peak sits, in px from the start: the middle on its own, today's column centre under a map. */
  peak?: number;
  /** Draws the line once over --motion-draw (a moment's trigger only); without it, the line is drawn at once. */
  play?: boolean;
  /** Under a map that cascades in the same moment (E2): the line starts drawing once the cascade is under way. */
  after?: "cascade";
};

/** The peak rises from the baseline (y 13) to y 2 over 8px on each side, as the logo mark does. */
const BASE = 13;
const TOP = 2;
const HALF = 8;

/**
 * The Pulse line (DESIGN.md Motion > Moments): the logo mark as a 1px stroke in the area accent, decorative
 * (aria-hidden). It is drawn at rest unless `play` is set, and under reduced motion always (M7); the drawing is
 * the CSS of .ui-pulse (its dash offset from 1 to 0 over pathLength 1).
 */
export function PulseLine({ width = 120, peak = width / 2, play = false, after }: PulseLineProps) {
  const reduce = usePrefersReducedMotion();
  const playing = play && !reduce;
  const d = `M0 ${BASE} H${peak - HALF} L${peak} ${TOP} L${peak + HALF} ${BASE} H${Math.max(width, peak + HALF)}`;
  return (
    <svg
      className="ui-pulse"
      width={width}
      height={16}
      viewBox={`0 0 ${width} 16`}
      aria-hidden="true"
      focusable="false"
      data-play={playing ? "" : undefined}
      data-after={after}
    >
      <path pathLength={1} d={d} />
    </svg>
  );
}
