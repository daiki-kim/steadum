"use client";

import type { ReactNode } from "react";

import { PulseLine } from "./pulse-line";

/**
 * The first-record mark (DESIGN.md Motion > Moments E4, first-record): under the row the user just saved as the
 * first record of its kind, one fixed phrase under a 120px Pulse line that draws once over --motion-draw as the mark
 * mounts. Under reduced motion the line is drawn at once (M7). It mounts only on the save's answer
 * (src/client/arrival-mark.ts), never on a load, a re-fetch or a revisit.
 */
export function FirstRecordMark({ children }: { children: ReactNode }) {
  return (
    <div className="ui-first-record" data-testid="first-record-mark">
      <PulseLine play />
      <p className="ui-first-record__text">{children}</p>
    </div>
  );
}
