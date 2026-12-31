"use client";

import { usePrefersReducedMotion } from "./motion";

export type StepperProps = {
  /** The current step, from 1. */
  step: number;
  /** How many steps there are (the intro has five). */
  total?: number;
  /** Fills the current segment once over --motion-fill (a moment's trigger only, Moments E1). */
  play?: boolean;
};

/**
 * Stepper (DESIGN.md Motion > Moments, E1): one segment per step (done and current filled, upcoming in the
 * outline colour), decorative, and the visible "n / total" that carries the state in text. The current segment
 * fills from the inline start only when `play` is set and motion is not reduced (M7).
 */
export function Stepper({ step: asked, total = 5, play = false }: StepperProps) {
  const reduce = usePrefersReducedMotion();
  // A step outside 1..total is drawn at the nearest end: the count never reads "0 / 5" or "6 / 5".
  const step = Math.min(total, Math.max(1, Math.round(asked)));
  return (
    <div className="ui-stepper" data-play={play && !reduce ? "" : undefined}>
      <span className="ui-stepper__track">
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className="ui-stepper__segment" aria-hidden="true" data-state={i + 1 < step ? "done" : i + 1 === step ? "current" : "upcoming"}>
            <span className="ui-stepper__fill" />
          </span>
        ))}
      </span>
      <span className="ui-stepper__count">{`${step} / ${total}`}</span>
    </div>
  );
}
