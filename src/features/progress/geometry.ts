/**
 * Geometry of the progress screen's trend charts (B-041), in percentages of
 * the plot area like the exercise chart (B-015), so a chart scales with its
 * container without measuring it. Pure, unit-tested.
 */

import { niceMax } from "@/features/workouts/progress";
import { addDays, compareDate } from "@/shared/time";

export type TrendValue = {
  date: string;
  value: number;
  /** The day's total adds only the known values (Known values only, spec 7.7). */
  partial?: boolean;
};

/** A target value in force from `from` to `to` (local dates, both included). */
export type TargetStep = { from: string; to: string; value: number };

export type Span = { from: string; to: string };

export type TrendDot = TrendValue & {
  /** 0 (first day) … 100 (last day). */
  x: number;
  /** 0 (axis bottom) … 100 (axis top). */
  y: number;
};

export type TargetSegment = TargetStep & {
  /** Left and right edge, 0 … 100: the half days around the first and last day. */
  x1: number;
  x2: number;
  y: number;
};

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

const STEPS = [1, 2, 2.5, 5, 10];

/** The smallest 1, 2, 2.5, 5 or 10 × 10ⁿ at or above `value` (> 0). */
function niceStep(value: number): number {
  const base = 10 ** Math.floor(Math.log10(value));
  for (const step of STEPS) {
    const candidate = Number((step * base).toPrecision(12));
    if (candidate >= value) return candidate;
  }
  return Number((10 * base).toPrecision(12));
}

const clean = (value: number) => Number(value.toPrecision(12));

/**
 * The value axis over `values`: from 0 to a nice maximum when `zero` (intake
 * amounts), otherwise a nice band around the values (a weight of 70 kg is not drawn
 * against 0 kg). Returns the bottom, the top and the three gridline values.
 */
export function valueAxis(values: readonly number[], zero: boolean): { low: number; high: number; ticks: number[] } {
  if (zero || values.length === 0) {
    const high = niceMax(Math.max(0, ...values));
    return { low: 0, high, ticks: [0, clean(high / 2), high] };
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  // About two gridline steps cover the values, with half a step of room so no
  // dot sits on the edge; a flat series still gets a band around it.
  const step = niceStep(Math.max(max - min, Math.abs(max) * 0.02, 0.1) / 2);
  let low = clean(Math.floor((min - step / 2) / step) * step);
  const high = clean(Math.ceil((max + step / 2) / step) * step);
  if (low < 0 && min >= 0) low = 0;
  return { low, high, ticks: [low, clean((low + high) / 2), high] };
}

/**
 * The steps of a target line over `span` from sets that each start on
 * `effectiveFrom` and last until the next one starts (spec 7.6). Sets that end
 * before the span or start after it are left out; the first is cut to the span.
 */
export function targetSteps<T extends { effectiveFrom: string }>(sets: readonly T[], span: Span, valueOf: (set: T) => number): TargetStep[] {
  const steps: TargetStep[] = [];
  sets.forEach((set, index) => {
    const next = sets[index + 1];
    const from = compareDate(set.effectiveFrom, span.from) < 0 ? span.from : set.effectiveFrom;
    const to = next ? addDays(next.effectiveFrom, -1) : span.to;
    const end = compareDate(to, span.to) > 0 ? span.to : to;
    if (compareDate(from, end) <= 0) steps.push({ from, to: end, value: valueOf(set) });
  });
  return steps;
}

/**
 * Dots of `values` and segments of `targets` on a time axis from `span.from`
 * to `span.to` (both included) and the value axis of both. A span of one day
 * puts its dot in the middle.
 */
export function trendGeometry({
  values,
  targets = [],
  span,
  zero,
}: {
  values: readonly TrendValue[];
  targets?: readonly TargetStep[];
  span: Span;
  zero: boolean;
}) {
  const axis = valueAxis([...values.map((v) => v.value), ...targets.map((t) => t.value)], zero);
  const first = dayNumber(span.from);
  const days = dayNumber(span.to) - first;
  const x = (date: string, offset = 0) => (days > 0 ? Math.min(100, Math.max(0, ((dayNumber(date) + offset - first) / days) * 100)) : 50);
  const y = (value: number) => ((value - axis.low) * 100) / (axis.high - axis.low);
  const dots: TrendDot[] = values.map((v) => ({ ...v, x: x(v.date), y: y(v.value) }));
  const segments: TargetSegment[] = targets.map((t) => ({
    ...t,
    x1: days > 0 ? x(t.from, -0.5) : 0,
    x2: days > 0 ? x(t.to, 0.5) : 100,
    y: y(t.value),
  }));
  return { ...axis, dots, segments };
}
