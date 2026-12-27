/**
 * Contribution map vocabulary shared by the aggregation API
 * (`src/server/aggregates/contributions`) and the heatmap
 * (`src/features/heatmap`), spec §11. Nothing here imports server code.
 */

export const CONTRIBUTION_KINDS = ["workouts", "meals"] as const;
export type ContributionKind = (typeof CONTRIBUTION_KINDS)[number];

/** Five levels including "no records" (spec 11.1). */
export type ContributionLevel = 0 | 1 | 2 | 3 | 4;
export const CONTRIBUTION_LEVELS = [0, 1, 2, 3, 4] as const satisfies readonly ContributionLevel[];

/**
 * The parts of a workout day with cardio (WK-5): its strength working sets and
 * its cardio time, so the day is named by them and cardio is never called a set.
 */
export type CardioParts = {
  /** Strength working sets with a result (cardio entries are not sets). */
  strengthSets: number;
  /** Total cardio duration in seconds; always above 0 when present. */
  cardioSeconds: number;
};

/**
 * One day with a non-zero count. Days missing from a list count 0. A workout
 * day with cardio also carries `cardio`; `count` stays the spec 11.2 level input.
 */
export type ContributionDay = { date: string; count: number; level: ContributionLevel; cardio?: CardioParts };

/** `GET /api/v1/contributions`. */
export type Contributions = {
  /** Today in the owner's time zone; the last cell of both maps. */
  today: string;
  /** First day of the 53 weeks (a Sunday, `last53Weeks`). */
  from: string;
  /**
   * Per start date of completed sessions, set-equivalents (spec 11.2): strength
   * working sets with a result plus cardio converted to sets (WK-5); the parts
   * are in `cardio` when the day has cardio.
   */
  workouts: ContributionDay[];
  /** Meal slots with at least one food entry, per local date (spec 11.3). */
  meals: ContributionDay[];
};

/** Spec 11.2: 0 sets / 1–4 / 5–8 / 9–12 / 13 and more. */
export function workoutLevel(sets: number): ContributionLevel {
  if (sets <= 0) return 0;
  if (sets <= 4) return 1;
  if (sets <= 8) return 2;
  if (sets <= 12) return 3;
  return 4;
}

/** Spec 11.3: the number of meal slots (0–4) is the level. */
export function mealLevel(slots: number): ContributionLevel {
  if (slots <= 0) return 0;
  return Math.min(4, Math.floor(slots)) as ContributionLevel;
}

export function contributionLevel(kind: ContributionKind, count: number): ContributionLevel {
  return kind === "workouts" ? workoutLevel(count) : mealLevel(count);
}

/** The dated URL a cell opens (DESIGN.md Navigation and URLs). */
export function contributionHref(kind: ContributionKind, date: string): string {
  return `/${kind}/${date}`;
}
