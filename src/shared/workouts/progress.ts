/**
 * API shapes and period definitions for exercise progress and history (spec 6.6, 6.7, B-015).
 * The server (aggregation) and the screens (chart and list) use the same definitions.
 */

import { addDays } from "@/shared/time";

import type { RecordMode } from "@/shared/exercises";

/** The chart period. `all` starts from the first recorded day (spec 6.7 "the period can be switched"). */
export const PROGRESS_RANGES = ["30d", "90d", "1y", "all"] as const;
export type ProgressRange = (typeof PROGRESS_RANGES)[number];
export const DEFAULT_PROGRESS_RANGE: ProgressRange = "90d";

const RANGE_DAYS: Record<Exclude<ProgressRange, "all">, number> = { "30d": 30, "90d": 90, "1y": 365 };

export function isProgressRange(value: unknown): value is ProgressRange {
  return typeof value === "string" && (PROGRESS_RANGES as readonly string[]).includes(value);
}

/** The first local date of the period (N days including today). `null` for `all` (no lower bound). */
export function progressRangeStart(range: ProgressRange, today: string): string | null {
  return range === "all" ? null : addDays(today, -(RANGE_DAYS[range] - 1));
}

/** One weighted day (spec 6.7): the sum of weight × reps × side multiplier over working sets, and the maximum weight. */
export type WeightedProgressPoint = {
  date: string;
  /** The completed sessions that started on that day (in start order). */
  sessionIds: string[];
  totalVolumeKg: number;
  maxWeightKg: number;
};

/** One bodyweight day (spec 6.7): the total reps over working sets, and the maximum added weight (`null` if no set was weighted). */
export type BodyweightProgressPoint = {
  date: string;
  sessionIds: string[];
  totalReps: number;
  maxAddedWeightKg: number | null;
};

/**
 * One cardio day (spec 6.7, WK-3): the total time and distance of the recorded
 * entries, and the average pace over the entries that have a distance (their
 * time ÷ their distance). Distance and pace are `null` when no entry of the
 * day has a distance.
 */
export type CardioProgressPoint = {
  date: string;
  sessionIds: string[];
  totalDurationSeconds: number;
  /** Metres. */
  totalDistanceM: number | null;
  /** Seconds per km, rounded to whole seconds. */
  averagePaceSecondsPerKm: number | null;
};

type ProgressBase = {
  exercise: { id: string; name: string; archived: boolean };
  range: ProgressRange;
  /** Today in the owner's time zone. */
  today: string;
  /** The first day of the period. `null` for `all`. */
  from: string | null;
};

/** Response of `GET /api/v1/exercises/[id]/progress?range=`. Points only for days with records, oldest first. */
export type ExerciseProgress =
  | (ProgressBase & { recordMode: "weighted"; points: WeightedProgressPoint[] })
  | (ProgressBase & { recordMode: "bodyweight"; points: BodyweightProgressPoint[] })
  | (ProgressBase & { recordMode: "cardio"; points: CardioProgressPoint[] });

/**
 * One exercise in history: the number of working sets with a result (cardio:
 * entries with a duration), and the volume (weighted), total reps (bodyweight)
 * or total time and distance (cardio).
 */
export type HistoryExercise = {
  exerciseId: string | null;
  name: string;
  recordMode: RecordMode;
  workingSets: number;
  /** Weighted only. `null` for bodyweight. */
  totalVolumeKg: number | null;
  /** Bodyweight only. `null` otherwise. */
  totalReps: number | null;
  /** Cardio only (seconds). `null` otherwise. */
  totalDurationSeconds: number | null;
  /** Cardio only (metres); also `null` when no entry has a distance. */
  totalDistanceM: number | null;
};

/** One (completed) session in history. `date` is the start date in the owner's time zone. */
export type HistorySession = {
  id: string;
  name: string;
  date: string;
  startedAt: string;
  endedAt: string;
  /** The effective duration (WK-6, `effectiveDuration`): entered, else a cardio-only session's total, else `null`. */
  durationSeconds: number | null;
  exercises: HistoryExercise[];
};

/** Response of `GET /api/v1/workout-history?cursor=&limit=`. Newest first. `nextCursor: null` when there is no more. */
export type WorkoutHistoryPage = { items: HistorySession[]; nextCursor: string | null };

export const HISTORY_PAGE_DEFAULT = 20;
export const HISTORY_PAGE_MAX = 50;

/** kg is numeric(7,3), so round to grams (removes floating-point summation error). */
export function roundKg(kg: number): number {
  return Math.round(kg * 1000) / 1000;
}
