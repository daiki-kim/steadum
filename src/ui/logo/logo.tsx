import type { ReactNode } from "react";

import { LOGO_MARKS, markVariantFor } from "./marks";

export type LogoProps = {
  /** Width and height of the mark in CSS pixels; below 24px and up to 32px the thicker drawings are used. */
  size: number;
  /** The word "Steadum" beside the mark (default). */
  wordmark?: boolean;
  /** A line under the mark and the wordmark, across both (the sidebar's tagline). */
  caption?: ReactNode;
  /** A small label beside the wordmark, in its row (the beta label, BETA-1). */
  badge?: ReactNode;
};

/**
 * The Steadum logo (DESIGN.md Logo): the Calm Pulse mark and the wordmark.
 * The mark is decorative (aria-hidden); the brand name is read from the
 * wordmark's text. Colors come from the tokens through CSS (`.ui-logo__line`:
 * --color-text, `.ui-logo__peak`: --color-primary), so green stays on the peak.
 */
export function Logo({ size, wordmark = true, caption, badge }: LogoProps) {
  const drawing = LOGO_MARKS[markVariantFor(size)];
  const stroke = String(drawing.stroke);
  return (
    <span className={caption ? "ui-logo ui-logo--captioned" : "ui-logo"}>
      <svg className="ui-logo__mark" width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
        <path className="ui-logo__line" d={drawing.lines[0]} strokeWidth={stroke} strokeLinecap="round" />
        <path className="ui-logo__peak" d={drawing.peak} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
        <path className="ui-logo__line" d={drawing.lines[1]} strokeWidth={stroke} strokeLinecap="round" />
      </svg>
      {wordmark ? (
        <span className="ui-logo__text">
          {badge ? (
            <span className="ui-logo__name">
              <span className="ui-logo__wordmark">Steadum</span>
              {badge}
            </span>
          ) : (
            <span className="ui-logo__wordmark">Steadum</span>
          )}
          {caption ? <span className="ui-logo__caption">{caption}</span> : null}
        </span>
      ) : null}
    </span>
  );
}
