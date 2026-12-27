/**
 * Workout arithmetic shared by server and client (spec 6.2, 6.6, 6.7). Pure
 * functions: the session screen (B-014) and the progress aggregation (B-015)
 * use the same definitions as the completion check of the session API.
 */

import type { RecordMode, SideMultiplier } from "@/shared/exercises";

export const SET_KINDS = ["warmup", "working"] as const;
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
 * Whether a set has a result entered (spec 6.6 "a result was entered"):
 * weighted sets need both a weight and reps, bodyweight sets need reps, and a
 * cardio entry needs its duration (the distance is optional, WK-3).
 */
export function hasResult(
  set: { weightKg: number | null; reps: number | null; durationSeconds?: number | null },
  recordMode: RecordMode,
): boolean {
  if (recordMode === "cardio") return set.durationSeconds !== undefined && set.durationSeconds !== null;
  if (set.reps === null) return false;
  return recordMode === "bodyweight" || set.weightKg !== null;
}
