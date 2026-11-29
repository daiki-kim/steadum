"use client";

import Link from "next/link";

import { trendGeometry, type Span, type TargetStep, type TrendValue } from "./geometry";

export type TrendChartProps = {
  values: readonly TrendValue[];
  targets?: readonly TargetStep[];
  span: Span;
  /** Intake starts at 0; body values get a band around them. */
  zero: boolean;
  /** A tick value without the unit. */
  formatTick: (value: number) => string;
  formatDate: (date: string) => string;
  /** Name of one dot (its tooltip): date and value. */
  dotLabel: (value: TrendValue) => string;
  /** Makes each dot a link to that day's record. */
  dayHref?: (date: string) => string;
  testId: string;
};

/**
 * A line chart of one value per day with an optional stepped target line,
 * drawn with HTML and an SVG line in percentages of the plot like the
 * exercise chart (B-015): no measuring, no chart library. The drawing is
 * hidden from assistive technology and out of the tab order; the caption and
 * the numbers table next to it carry the same values (spec 14).
 *
 * The positions are written as inline percentages because they are data,
 * not styling; every look lives in progress.css.
 */
export function TrendChart({ values, targets = [], span, zero, formatTick, formatDate, dotLabel, dayHref, testId }: TrendChartProps) {
  const { ticks, dots, segments } = trendGeometry({ values, targets, span, zero });
  const line = dots.map((d) => `${d.x},${100 - d.y}`).join(" ");
  return (
    <div className="pg-chart" aria-hidden="true" data-testid={testId}>
      <div className="pg-chart__area">
        <div className="pg-chart__ticks">
          {ticks.map((tick, index) => (
            <span key={index} className="pg-chart__tick" style={{ bottom: `${(index / (ticks.length - 1)) * 100}%` }}>
              {formatTick(tick)}
            </span>
          ))}
        </div>
        <div className="pg-chart__plot" data-testid={`${testId}-plot`}>
          {ticks.map((_, index) => (
            <span key={index} className="pg-chart__grid" style={{ bottom: `${(index / (ticks.length - 1)) * 100}%` }} />
          ))}
          {segments.map((segment) => (
            <span
              key={segment.from}
              className="pg-chart__target"
              data-testid={`${testId}-target`}
              data-from={segment.from}
              data-to={segment.to}
              data-value={segment.value}
              data-y={segment.y}
              style={{ left: `${segment.x1}%`, width: `${segment.x2 - segment.x1}%`, bottom: `${segment.y}%` }}
            />
          ))}
          {dots.length > 1 ? (
            <svg className="pg-chart__line" viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
              <polyline points={line} vectorEffect="non-scaling-stroke" />
            </svg>
          ) : null}
          {dots.map((dot) => {
            const props = {
              className: dot.partial ? "pg-chart__dot pg-chart__dot--partial" : "pg-chart__dot",
              title: dotLabel(dot),
              "data-testid": `${testId}-dot`,
              "data-date": dot.date,
              "data-value": dot.value,
              "data-y": dot.y,
              "data-partial": dot.partial ? "true" : undefined,
              style: { left: `${dot.x}%`, bottom: `${dot.y}%` },
            };
            return dayHref ? (
              <Link key={dot.date} {...props} href={dayHref(dot.date)} prefetch={false} tabIndex={-1}>
                <span className="pg-chart__mark" />
              </Link>
            ) : (
              <span key={dot.date} {...props}>
                <span className="pg-chart__mark" />
              </span>
            );
          })}
        </div>
      </div>
      <div className="pg-chart__x">
        <span>{formatDate(span.from)}</span>
        <span>{formatDate(span.to)}</span>
      </div>
    </div>
  );
}
