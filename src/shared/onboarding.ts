/**
 * First-run onboarding (spec 4.5): the intro shown once after the first
 * sign-up, and one dismissible first-visit hint per area. Shared by the
 * server (stored per user) and the client (what the frame shows).
 */

/** The areas that carry a first-visit hint, in navigation order. Settings has none. */
export const HINT_AREAS = ["today", "workouts", "meals", "progress"] as const;
export type HintArea = (typeof HINT_AREAS)[number];

/** `pending`: the intro is still to be shown; otherwise how it ended. */
export const INTRO_STATES = ["pending", "completed", "skipped"] as const;
export type IntroState = (typeof INTRO_STATES)[number];

/** How the user ended the intro. */
export const INTRO_OUTCOMES = ["completed", "skipped"] as const;
export type IntroOutcome = (typeof INTRO_OUTCOMES)[number];

/** What the user logs most, answered in the intro's first step (ONB-3). Unanswered is stored as NULL and read as `both`. */
export const LOG_FOCUSES = ["workouts", "meals", "both"] as const;
export type LogFocus = (typeof LOG_FOCUSES)[number];

/** Whether each kind has at least one record the consistency map counts (spec 11.2, 11.3), with no date window. */
export type FirstRecords = { workouts: boolean; meals: boolean };

/**
 * What the app frame shows for one user. `round` names the current showing
 * of the intro (it changes when Settings replays it), so a browser that
 * already ended the intro locally can tell a replay from a stale read.
 */
export type OnboardingView = {
  introPending: boolean;
  /** The areas whose hint has not been dismissed yet. */
  hints: HintArea[];
  round: string;
  /** The intro's stored answer; `null` when never answered. */
  focus: LogFocus | null;
  /** Today's first-records card; `null` unless the "today" hint is still in `hints`. */
  firstRecords: FirstRecords | null;
};

/** Nothing to show: accounts that existed before onboarding, and users without a state row. */
export const NO_ONBOARDING: OnboardingView = { introPending: false, hints: [], round: "none", focus: null, firstRecords: null };

export function isHintArea(value: unknown): value is HintArea {
  return typeof value === "string" && (HINT_AREAS as readonly string[]).includes(value);
}

/** The hint area a URL belongs to (its first path segment), or `null` (Settings, admin, anything else). */
export function hintAreaOf(pathname: string): HintArea | null {
  const first = pathname.split("/").find(Boolean);
  return isHintArea(first) ? first : null;
}
