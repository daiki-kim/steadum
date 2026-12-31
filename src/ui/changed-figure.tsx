"use client";

import type { ReactNode } from "react";

import { useChangedSinceMount } from "./motion";

export type ChangedFigureProps = {
  /** The figure's value: a change from the one it was first shown with marks it changed (M6). */
  value: string | number;
  /** What is drawn (the formatted figure with its unit); `value` by default. */
  children?: ReactNode;
  className?: string;
};

/**
 * DESIGN.md Motion, changed figure: a figure the user's own action changed in this tab is drawn anew and fades
 * in (opacity 0 → 1 over --motion-fast; .ui-figure in components.css), showing its final value from the first
 * frame: no counting, no width animation. The value it mounts with (a load, a re-fetch, a cache restore) never
 * fades (M6), and nothing moves under reduced motion (M7).
 */
export function ChangedFigure({ value, children, className }: ChangedFigureProps) {
  const changed = useChangedSinceMount(value);
  return (
    <span key={String(value)} className={["ui-figure", className].filter(Boolean).join(" ")} data-changed={changed ? "" : undefined}>
      {children ?? value}
    </span>
  );
}
