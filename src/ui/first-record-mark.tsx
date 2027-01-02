"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { PulseLine } from "./pulse-line";

/**
 * The first-record mark (DESIGN.md Motion > Moments E4, first-record): under the row the user just saved as the
 * first record of its kind, one fixed phrase under a 120px Pulse line that draws once over --motion-draw as the mark
 * mounts. Under reduced motion the line is drawn at once (M7). It mounts only on the save's answer
 * (src/client/arrival-mark.ts), never on a load, a re-fetch or a revisit.
 *
 * `reveal`: the mark arrived with a navigation (a completed session opening its day), so it is scrolled into view
 * as it mounts, clear of what floats at the bottom of a phone (the floating button and the save's toast).
 */
export function FirstRecordMark({ children, reveal = false }: { children: ReactNode; reveal?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!reveal) return;
    // After the navigation's own scroll to the top of the new page.
    const frame = requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [reveal]);
  return (
    <div ref={ref} className="ui-first-record" data-testid="first-record-mark" data-reveal={reveal ? "" : undefined}>
      <PulseLine play />
      <p className="ui-first-record__text">{children}</p>
    </div>
  );
}
