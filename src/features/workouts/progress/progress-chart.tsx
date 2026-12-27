"use client";

import Link from "next/link";

import { chartGeometry, type ChartValue } from "./chart";

export type ProgressChartProps = {
  values: readonly ChartValue[];
  /** The time axis, both ends included. */
  span: { from: string; to: string };
  /** A tick value without the unit. */
  formatTick: (value: number) => string;
  formatDate: (date: string) => string;
  /** Name of one dot: date and value. */
  dotLabel: (value: ChartValue) => string;
  dayHref: (date: string) => string;
};

/**
 * A line chart of one value per day, drawn with HTML and an SVG line in
 * percentages of the plot (no measuring, no chart library). Each dot is a link
 * to that day's record with a 44px hit area (spec 6.7: "from each day, go to
 * that session's details"). The drawing is hidden from assistive technology and out of the
 * tab order: the caption and the table of the screen carry the same values
 * with keyboard-reachable links (spec 14), so a long period is not hundreds of
 * tab stops.
 */
export function ProgressChart({ values, span, formatTick, formatDate, dotLabel, dayHref }: ProgressChartProps) {
  const { ticks, dots } = chartGeometry(values, span);
  const line = dots.map((d) => `${d.x},${100 - d.y}`).join(" ");
  return (
    <div className="wp-chart" aria-hidden="true" data-testid="progress-chart">
      <div className="wp-chart__area">
        <div className="wp-chart__ticks">
          {/* The widest label in the flow sizes the column, so a long one (a clock such as 1:40:00) is not cut off (WK-5). */}
          <span className="wp-chart__sizer">{ticks.map(formatTick).reduce((a, b) => (b.length > a.length ? b : a), "")}</span>
          {ticks.map((tick, index) => (
            <span key={index} className="wp-chart__tick" style={{ bottom: `${(index / (ticks.length - 1)) * 100}%` }}>
              {formatTick(tick)}
            </span>
          ))}
        </div>
        <div className="wp-chart__plot">
          {ticks.map((_, index) => (
            <span key={index} className="wp-chart__grid" style={{ bottom: `${(index / (ticks.length - 1)) * 100}%` }} />
          ))}
          {dots.length > 1 ? (
            <svg className="wp-chart__line" viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
              <polyline points={line} vectorEffect="non-scaling-stroke" />
            </svg>
          ) : null}
          {dots.map((dot) => (
            <Link
              key={dot.date}
              className="wp-chart__dot"
              href={dayHref(dot.date)}
              prefetch={false}
              tabIndex={-1}
              title={dotLabel(dot)}
              data-date={dot.date}
              data-value={dot.value}
              data-y={dot.y}
              style={{ left: `${dot.x}%`, bottom: `${dot.y}%` }}
            >
              <span className="wp-chart__mark" />
            </Link>
          ))}
        </div>
      </div>
      <div className="wp-chart__x">
        <span>{formatDate(span.from)}</span>
        <span>{formatDate(span.to)}</span>
      </div>
    </div>
  );
}
