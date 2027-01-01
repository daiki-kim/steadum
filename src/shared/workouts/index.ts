/**
 * Workout arithmetic shared by server and client (spec 6.2, 6.6, 6.7). Pure
 * functions: the session screen (B-014) and the progress aggregation (B-015)
 * use the same definitions as the completion check of the session API.
 */

import type { RecordMode, SideMultiplier } from "@/shared/exercises";

export const SET_KINDS = ["warmup", "working"] as const;

/** Bounds of a session's entered duration (WK-6): whole minutes 1–1440, stored as seconds. */
/** The API's field error for a `startedAt` / `endedAt` after now (422); the session screen maps it to its own copy (WK-6). */
export const FUTURE_TIME_MESSAGE = "Must not be in the future.";

export const SESSION_DURATION_MIN_SECONDS = 60;
export const SESSION_DURATION_MAX_SECONDS = 86_400;

/** Where a session's duration comes from: the user's entry, or the cardio total of a cardio-only session. */
export type DurationSource = "entered" | "cardio";

/** The parts of a session exercise the duration reads. */
export type DurationExercise = {
  recordMode: RecordMode;
  sets: readonly { kind: SetKind; durationSeconds: number | null }[];
};
export type SetKind = (typeof SET_KINDS)[number];

/** kg are stored with gram precision (numeric(7,3)), so volumes are rounded to grams. */
function toGrams(kg: number): number {
  return Math.round(kg * 1000) / 1000;
}

/**
 * Volume of one set: `weight × reps × side multiplier` (spec 6.2). `null`
 * while the weight or the reps are not entered (0 is a value, not missing).
 */
export function setVolume(set: { weightKg: number | null; reps: number | null }, sideMultiplier: SideMultiplier): number | null {
  if (set.weightKg === null || set.reps === null) return null;
  return toGrams(set.weightKg * set.reps * sideMultiplier);
}

/** Total volume of the working sets (warm-ups excluded, spec 6.7); sets without both values count as 0. */
export function workingVolume(
  sets: readonly { kind: SetKind; weightKg: number | null; reps: number | null }[],
  sideMultiplier: SideMultiplier,
): number {
  let total = 0;
  for (const set of sets) {
    if (set.kind !== "working") continue;
    total += setVolume(set, sideMultiplier) ?? 0;
  }
  return toGrams(total);
}

/**
 * A session's duration (WK-6, DESIGN-7 2.3): the value the user entered,
 * else, for a session whose exercises are all cardio, the total time of its
 * working cardio entries, else none (`null`, also when that total is 0). It
 * is never start to completion. The API, the history and the session screen
 * all use this one definition.
 */
export function effectiveDuration(
  enteredSeconds: number | null,
  exercises: readonly DurationExercise[],
): { seconds: number; source: DurationSource } | null {
  if (enteredSeconds !== null) return { seconds: enteredSeconds, source: "entered" };
  if (exercises.length === 0 || exercises.some((exercise) => exercise.recordMode !== "cardio")) return null;
  let total = 0;
  for (const exercise of exercises) {
    for (const set of exercise.sets) if (set.kind === "working") total += set.durationSeconds ?? 0;
  }
  return total > 0 ? { seconds: total, source: "cardio" } : null;
}

/**
 * Whether a set has a result entered (spec 6.6 "a result was entered"):
 * weighted sets need both a weight and reps, bodyweight sets need reps, and a
 * cardio entry needs its duration (the distance is optional, WK-3).
 */
export function hasResult(set: { weightKg: number | null; reps: number | null; durationSeconds: number | null }, recordMode: RecordMode): boolean {
  if (recordMode === "cardio") return set.durationSeconds !== null;
  if (set.reps === null) return false;
  return recordMode === "bodyweight" || set.weightKg !== null;
}
