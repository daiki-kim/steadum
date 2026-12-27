import type { ChartValue } from "./chart";
import type { ShownProgress } from "./queries";

/** The record modes this screen charts (cardio: WK-5). */
type ChartedMode = ShownProgress["recordMode"];

/** The values a progress chart can show (spec 6.7), per record mode. */
export const METRICS = {
  weighted: ["volume", "maxWeight"],
  bodyweight: ["reps", "maxAdded"],
} as const satisfies Record<ChartedMode, readonly string[]>;

export type ProgressMetric = (typeof METRICS)[ChartedMode][number];

/** `metric` when it belongs to `mode`, otherwise the mode's first metric. */
export function metricFor(mode: ChartedMode, metric: string | null | undefined): ProgressMetric {
  const options: readonly string[] = METRICS[mode];
  return (metric && options.includes(metric) ? metric : options[0]) as ProgressMetric;
}

/** Whether the metric is in kg (else reps). */
export const isKgMetric = (metric: ProgressMetric) => metric !== "reps";

/**
 * The chart values of `metric`, oldest first. A day without added weight has
 * no value for `maxAdded` (it is not drawn as 0 kg).
 */
export function metricValues(progress: ShownProgress, metric: ProgressMetric): ChartValue[] {
  if (progress.recordMode === "weighted") {
    return progress.points.map((p) => ({ date: p.date, value: metric === "maxWeight" ? p.maxWeightKg : p.totalVolumeKg }));
  }
  const values: ChartValue[] = [];
  for (const p of progress.points) {
    if (metric === "maxAdded") {
      if (p.maxAddedWeightKg !== null) values.push({ date: p.date, value: p.maxAddedWeightKg });
    } else {
      values.push({ date: p.date, value: p.totalReps });
    }
  }
  return values;
}
