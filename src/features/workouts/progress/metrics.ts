import type { ChartValue } from "./chart";
import type { ShownProgress } from "./queries";

/** The record modes this screen charts. */
type ChartedMode = ShownProgress["recordMode"];

/** The values a progress chart can show (spec 6.7), per record mode. */
export const METRICS = {
  weighted: ["volume", "maxWeight"],
  bodyweight: ["reps", "maxAdded"],
  cardio: ["duration", "distance", "pace"],
} as const satisfies Record<ChartedMode, readonly string[]>;

export type ProgressMetric = (typeof METRICS)[ChartedMode][number];

/** `metric` when it belongs to `mode`, otherwise the mode's first metric. */
export function metricFor(mode: ChartedMode, metric: string | null | undefined): ProgressMetric {
  const options: readonly string[] = METRICS[mode];
  return (metric && options.includes(metric) ? metric : options[0]) as ProgressMetric;
}

/**
 * How a value is written: kg, reps, a clock (total time), km, or a clock per
 * km (pace). The chart holds time and pace in minutes, so its axis reads in
 * whole minutes; the text shows them as clocks.
 */
export type MetricUnit = "kg" | "reps" | "clock" | "km" | "pace";

const UNITS: Record<ProgressMetric, MetricUnit> = {
  volume: "kg",
  maxWeight: "kg",
  reps: "reps",
  maxAdded: "kg",
  duration: "clock",
  distance: "km",
  pace: "pace",
};

export const metricUnit = (metric: ProgressMetric): MetricUnit => UNITS[metric];

/** Pace: a lower value is the better one (faster). */
export const lowerIsBetter = (metric: ProgressMetric) => metric === "pace";

/**
 * The chart values of `metric`, oldest first. A day without added weight
 * (`maxAdded`) or without a distance (`distance`, `pace`) has no value: it is
 * not drawn as 0. Time and pace are in minutes, distance in km.
 */
export function metricValues(progress: ShownProgress, metric: ProgressMetric): ChartValue[] {
  const values: ChartValue[] = [];
  const push = (date: string, value: number | null) => {
    if (value !== null) values.push({ date, value });
  };
  if (progress.recordMode === "weighted") {
    for (const p of progress.points) push(p.date, metric === "maxWeight" ? p.maxWeightKg : p.totalVolumeKg);
  } else if (progress.recordMode === "bodyweight") {
    for (const p of progress.points) push(p.date, metric === "maxAdded" ? p.maxAddedWeightKg : p.totalReps);
  } else {
    for (const p of progress.points) {
      if (metric === "distance") push(p.date, p.totalDistanceM === null ? null : p.totalDistanceM / 1000);
      else if (metric === "pace") push(p.date, p.averagePaceSecondsPerKm === null ? null : p.averagePaceSecondsPerKm / 60);
      else push(p.date, p.totalDurationSeconds / 60);
    }
  }
  return values;
}
