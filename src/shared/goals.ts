/**
 * Body goals (spec 9): shapes and arithmetic shared by the API (src/server/goals)
 * and the screens (src/features/goals), so the differences a screen shows are
 * computed one way (B-031).
 */

import { BODY_FAT_DECIMALS, WEIGHT_DECIMALS } from "./body";

export const BODY_GOAL_STATUSES = ["active", "achieved", "cancelled"] as const;
export type BodyGoalStatus = (typeof BODY_GOAL_STATUSES)[number];

/** How an active goal ends (spec 9.1: achieved or cancelled). */
export const BODY_GOAL_END_STATUSES = ["achieved", "cancelled"] as const;
export type BodyGoalEndStatus = (typeof BODY_GOAL_END_STATUSES)[number];

/** `GET /api/v1/body-goals` returns at most this many ended goals, most recently ended first. */
export const PAST_GOALS_LIMIT = 100;

/** One goal as the API returns it. */
export type BodyGoal = {
  id: string;
  targetWeightKg: number;
  /** `null` when no target body fat percentage was set. */
  targetBodyFatPercent: number | null;
  /** Deadline (a local date), or `null`. */
  deadline: string | null;
  status: BodyGoalStatus;
  /** The latest weight / body fat percentage when the goal started; `null` when there was none. */
  startWeightKg: number | null;
  startBodyFatPercent: number | null;
  startedAt: string;
  /** `startedAt` / `endedAt` as local dates in the owner's time zone. */
  startedOn: string;
  endedAt: string | null;
  endedOn: string | null;
  version: number;
};

/** The latest value of one series (the newest record that has it), or `null`. */
export type LatestValue = { date: string; value: number } | null;

/** `GET /api/v1/body-goals`. */
export type BodyGoalsView = {
  /** Today in the owner's time zone (for the deadline and the deadline input). */
  today: string;
  /** Current values: the newest weight and the newest measured body fat percentage. */
  current: { weight: LatestValue; bodyFat: LatestValue };
  active: BodyGoal | null;
  /** Achieved and cancelled goals, most recently ended first (at most `PAST_GOALS_LIMIT`). */
  past: BodyGoal[];
};

/** One series of a goal: start, current and target values, the gap to the target (target − current) and the change since the start (current − start). */
export type GoalSeries = {
  start: number | null;
  current: number | null;
  target: number;
  /** `target − current`; `null` without a current value. Negative means the value must go down. */
  toTarget: number | null;
  /** `current − start`; `null` without both. */
  sinceStart: number | null;
};

export type GoalProgress = { weight: GoalSeries; bodyFat: GoalSeries | null };

/** Rounds away binary noise (68 - 70.3 = -2.299…) to the input's scale. */
const roundTo = (value: number, places: number) => {
  const rounded = Number(value.toFixed(places));
  return Object.is(rounded, -0) ? 0 : rounded;
};

function series(start: number | null, current: number | null, target: number, places: number): GoalSeries {
  return {
    start,
    current,
    target,
    toTarget: current === null ? null : roundTo(target - current, places),
    sinceStart: current === null || start === null ? null : roundTo(current - start, places),
  };
}

/**
 * The figures spec 9.2 shows for a goal against the current values. The
 * body fat series exists only when the goal has a target body fat percentage.
 */
export function goalProgress(goal: BodyGoal, current: BodyGoalsView["current"]): GoalProgress {
  return {
    weight: series(goal.startWeightKg, current.weight?.value ?? null, goal.targetWeightKg, WEIGHT_DECIMALS),
    bodyFat:
      goal.targetBodyFatPercent === null
        ? null
        : series(goal.startBodyFatPercent, current.bodyFat?.value ?? null, goal.targetBodyFatPercent, BODY_FAT_DECIMALS),
  };
}

/** Whole days from `today` to `deadline` (both local dates); negative once it has passed. */
export function daysUntil(today: string, deadline: string): number {
  return Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}
