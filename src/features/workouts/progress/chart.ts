/**
 * Geometry of the progress chart, as percentages of the plot area so the
 * chart scales with its container without measuring it. Pure, unit-tested.
 */

export type ChartValue = { date: string; value: number };
export type ChartDot = ChartValue & {
  /** 0 (first day) … 100 (last day). */
  x: number;
  /** 0 (zero) … 100 (`yMax`). */
  y: number;
};

const STEPS = [1, 2, 2.5, 5, 10];

/** The smallest 1, 2, 2.5 or 5 × 10ⁿ at or above `max` (1 when there is nothing above zero). */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const base = 10 ** Math.floor(Math.log10(max));
  for (const step of STEPS) {
    const candidate = Number((step * base).toPrecision(12));
    if (candidate >= max) return candidate;
  }
  return Number((10 * base).toPrecision(12));
}

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

/**
 * Dots of `values` on a time axis from `from` to `to` (local dates, both
 * included) and a value axis from 0 to a nice maximum, with the three
 * gridline values. A span of one day puts its dot in the middle.
 */
export function chartGeometry(values: readonly ChartValue[], span: { from: string; to: string }) {
  const yMax = niceMax(Math.max(0, ...values.map((v) => v.value)));
  const first = dayNumber(span.from);
  const days = dayNumber(span.to) - first;
  const dots: ChartDot[] = values.map((v) => ({
    ...v,
    x: days > 0 ? ((dayNumber(v.date) - first) / days) * 100 : 50,
    y: (v.value * 100) / yMax,
  }));
  return { yMax, ticks: [0, yMax / 2, yMax], dots };
}
