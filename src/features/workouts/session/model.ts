/**
 * The session screen's data and pure rules (spec 6.2, 6.4–6.6). The types
 * mirror the representations of `/api/v1/workout-sessions/**`
 * (src/server/workouts/schema.ts, B-012) and its targets (B-013); the
 * arithmetic is `src/shared/workouts`, the same definitions the API completes
 * a session with.
 */

import type { ApiErrorInfo } from "@/client/api";
import type { SaveState } from "@/client/save-state";
import type { Equipment, RecordMode, SideMultiplier } from "@/shared/exercises";
import { compareDate, localDateTimeToInstant, localTimeOf, todayIn, toLocalDate } from "@/shared/time";
import { effectiveDuration, hasResult, SESSION_DURATION_MAX_SECONDS, SESSION_DURATION_MIN_SECONDS, setVolume, type DurationSource, type SetKind } from "@/shared/workouts";

export type WorkoutSet = {
  id: string;
  kind: SetKind;
  weightKg: number | null;
  reps: number | null;
  addedWeightKg: number | null;
  assistanceWeightKg: number | null;
  /** Cardio only (else null): the entry's time in seconds and its optional distance in metres (10 m steps). */
  durationSeconds: number | null;
  distanceM: number | null;
  version: number;
};

export type SessionExercise = {
  id: string;
  exerciseId: string | null;
  name: string;
  recordMode: RecordMode;
  sideMultiplier: SideMultiplier;
  sets: WorkoutSet[];
  version: number;
};

export type WorkoutSession = {
  id: string;
  templateId: string | null;
  name: string;
  note: string;
  status: "active" | "completed";
  startedAt: string;
  endedAt: string | null;
  /** The effective duration as the server last computed it (WK-6); the screen recomputes it with `sessionDuration`. */
  durationSeconds: number | null;
  durationSource: DurationSource | null;
  exercises: SessionExercise[];
  version: number;
};

export type TargetSet = {
  weightKg: number | null;
  reps: number | null;
  addedWeightKg: number | null;
  assistanceWeightKg: number | null;
  durationSeconds: number | null;
  distanceM: number | null;
};

export type ExerciseTarget = {
  sessionExerciseId: string;
  exerciseId: string | null;
  source: { sessionId: string; startedAt: string } | null;
  sets: TargetSet[];
};

export type Template = { id: string; name: string; note: string; exercises: { exerciseId: string; name: string }[]; archived: boolean; version: number };

/** Limits of the API (B-012), checked here so the field error sits next to the input. */
export const WEIGHT_MAX_KG = 1000;
export const REPS_MAX = 1000;
export const SESSION_NAME_MAX = 100;
export const SESSION_NOTE_MAX = 1000;
export const SESSION_EXERCISES_MAX = 50;
export const SETS_PER_EXERCISE_MAX = 50;
/** Cardio limits of the API (WK-3): at most 24 hours, at most 1000 km in 0.01 km steps. */
export const DURATION_MAX_SECONDS = 86_400;
export const DISTANCE_MAX_KM = 1000;

export type InputGuidance = "barbellHint" | "perSideHint";

/**
 * What the results of an exercise ask the user to enter (spec 6.2): a barbell
 * exercise's weight is the total including the bar, and an exercise entered
 * per side takes one side's weight and reps (the volume doubles it). Only for
 * weighted exercises: a bodyweight one has no weight field, and its reps are
 * not multiplied. `equipment` is the catalog row's (the session keeps no
 * snapshot of it); `null` when it is gone or not loaded, so no barbell hint.
 */
export function inputGuidance(entry: Pick<SessionExercise, "recordMode" | "sideMultiplier">, equipment: Equipment | null): InputGuidance[] {
  if (entry.recordMode !== "weighted") return [];
  const hints: InputGuidance[] = [];
  if (equipment === "barbell") hints.push("barbellHint");
  if (entry.sideMultiplier === 2) hints.push("perSideHint");
  return hints;
}

/** Working sets with a result (spec 6.6), counted the way the API's completion check counts them. */
export function recordedWorkingSets(session: WorkoutSession): number {
  let count = 0;
  for (const entry of session.exercises) {
    for (const set of entry.sets) if (set.kind === "working" && hasResult(set, entry.recordMode)) count += 1;
  }
  return count;
}

export type RecordedCounts = { sets: number; entries: number };

/**
 * The recorded strength working sets and the recorded cardio entries of a
 * session, apart (WK-5): the copy calls a cardio entry 記録, never 本番セット,
 * though both count for completion (spec 6.2, 6.6).
 */
export function recordedCounts(session: WorkoutSession): RecordedCounts {
  const counts = { sets: 0, entries: 0 };
  for (const entry of session.exercises) {
    for (const set of entry.sets) {
      if (set.kind !== "working" || !hasResult(set, entry.recordMode)) continue;
      if (entry.recordMode === "cardio") counts.entries += 1;
      else counts.sets += 1;
    }
  }
  return counts;
}

/** Which counts a session's copy names: its sets, its entries or both. */
export type RecordKind = "sets" | "entries" | "both";

/**
 * The counts a session's copy names: the recorded ones; with nothing
 * recorded, entries for a session of cardio alone and sets for any other.
 */
export function recordKind(session: WorkoutSession): RecordKind {
  const { sets, entries } = recordedCounts(session);
  if (sets > 0 && entries > 0) return "both";
  if (entries > 0) return "entries";
  if (sets > 0) return "sets";
  return isCardioOnly(session) ? "entries" : "sets";
}

/** A session whose exercises are all cardio (and at least one). */
export function isCardioOnly(session: WorkoutSession): boolean {
  return session.exercises.length > 0 && session.exercises.every((entry) => entry.recordMode === "cardio");
}

export type SessionStats = {
  exercises: number;
  workingSets: number;
  volumeKg: number;
  bodyweightReps: number;
  /** Cardio: the total time of the entries, and their total distance (`null` when none has one, not 0 km). */
  cardioSeconds: number;
  cardioDistanceM: number | null;
};

/**
 * The summary of a session: recorded working sets, weighted volume (spec 6.7),
 * bodyweight reps and cardio time and distance; warm-ups excluded.
 */
export function sessionStats(session: WorkoutSession): SessionStats {
  let volumeGrams = 0;
  let bodyweightReps = 0;
  let cardioSeconds = 0;
  let cardioDistanceM: number | null = null;
  for (const entry of session.exercises) {
    for (const set of entry.sets) {
      if (set.kind !== "working") continue;
      if (entry.recordMode === "bodyweight") bodyweightReps += set.reps ?? 0;
      else if (entry.recordMode === "cardio") {
        cardioSeconds += set.durationSeconds ?? 0;
        if (set.distanceM !== null) cardioDistanceM = (cardioDistanceM ?? 0) + set.distanceM;
      } else volumeGrams += Math.round((setVolume(set, entry.sideMultiplier) ?? 0) * 1000);
    }
  }
  return { exercises: session.exercises.length, workingSets: recordedWorkingSets(session), volumeKg: volumeGrams / 1000, bodyweightReps, cardioSeconds, cardioDistanceM };
}

/** `seconds`: past 59; `duration`: over 24 hours; `distancePrecision`: more than 2 decimals of a km. */
export type ParseProblem = "format" | "min" | "max" | "positive" | "precision" | "integer" | "seconds" | "duration" | "distancePrecision";
export type Parsed<T> = { ok: true; value: T } | { ok: false; problem: ParseProblem };

/** Full-width digits and marks (Japanese IME) and a decimal comma read as ASCII. */
function normalizeNumber(text: string): string {
  return text
    .trim()
    .replace(/[０-９．，－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(",", ".");
}

const NUMBER = /^-?(\d+(\.\d*)?|\.\d+)$/;

/**
 * A weight input in kg: empty is "not entered" (`null`). `zero` allows 0 (the
 * weight of a weighted set), `positive` does not (added / assistance weight).
 * Gram precision at most, never rounded (B-012).
 */
export function parseWeight(text: string, min: "zero" | "positive"): Parsed<number | null> {
  const normalized = normalizeNumber(text);
  if (normalized === "") return { ok: true, value: null };
  if (!NUMBER.test(normalized)) return { ok: false, problem: "format" };
  const value = Number(normalized);
  if (value < 0) return { ok: false, problem: "min" };
  if (min === "positive" && value === 0) return { ok: false, problem: "positive" };
  if (value > WEIGHT_MAX_KG) return { ok: false, problem: "max" };
  if (Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) return { ok: false, problem: "precision" };
  return { ok: true, value };
}

/** A reps input: empty is `null`, otherwise a whole number 0–1000. */
export function parseReps(text: string): Parsed<number | null> {
  const normalized = normalizeNumber(text);
  if (normalized === "") return { ok: true, value: null };
  if (!NUMBER.test(normalized)) return { ok: false, problem: "format" };
  const value = Number(normalized);
  if (value < 0) return { ok: false, problem: "min" };
  if (!Number.isInteger(value)) return { ok: false, problem: "integer" };
  if (value > REPS_MAX) return { ok: false, problem: "max" };
  return { ok: true, value };
}

export const numberText = (value: number | null): string => (value === null ? "" : String(value));

/** A cardio entry's time as typed: minutes and seconds in two inputs (spec 6.2). */
export type DurationDraft = { minutes: string; seconds: string };

/** A whole number 0 or more from one part of the time; empty is 0. */
function parseWhole(text: string): Parsed<number> {
  const normalized = normalizeNumber(text);
  if (normalized === "") return { ok: true, value: 0 };
  if (!NUMBER.test(normalized)) return { ok: false, problem: "format" };
  const value = Number(normalized);
  if (value < 0) return { ok: false, problem: "min" };
  if (!Number.isInteger(value)) return { ok: false, problem: "integer" };
  return { ok: true, value };
}

/**
 * The time of a cardio entry in seconds: both parts empty is "not entered"
 * (`null`); an empty part counts as 0. Seconds stay below 60, and the total is
 * more than 0 and at most 24 hours (the API's bounds, WK-3).
 */
export function parseDuration(draft: DurationDraft): Parsed<number | null> {
  if (normalizeNumber(draft.minutes) === "" && normalizeNumber(draft.seconds) === "") return { ok: true, value: null };
  const minutes = parseWhole(draft.minutes);
  if (!minutes.ok) return minutes;
  const seconds = parseWhole(draft.seconds);
  if (!seconds.ok) return seconds;
  if (seconds.value > 59) return { ok: false, problem: "seconds" };
  const total = minutes.value * 60 + seconds.value;
  if (total === 0) return { ok: false, problem: "positive" };
  if (total > DURATION_MAX_SECONDS) return { ok: false, problem: "duration" };
  return { ok: true, value: total };
}

/**
 * The problem of each time input, for an error under the box that caused it
 * (spec 13): a part that is not a whole number 0 or more, seconds past 59,
 * and the total (0, or more than 24 hours) under the minutes.
 */
export function durationProblems(draft: DurationDraft): { minutes?: ParseProblem; seconds?: ParseProblem } {
  const minutes = parseWhole(draft.minutes);
  const seconds = parseWhole(draft.seconds);
  const problems: { minutes?: ParseProblem; seconds?: ParseProblem } = {};
  if (!minutes.ok) problems.minutes = minutes.problem;
  if (!seconds.ok) problems.seconds = seconds.problem;
  else if (seconds.value > 59) problems.seconds = "seconds";
  if (problems.minutes === undefined && problems.seconds === undefined) {
    const total = parseDuration(draft);
    if (!total.ok) problems.minutes = total.problem;
  }
  return problems;
}

/** Whether two time inputs mean the same time ("5" and "05" seconds), else whether they read the same. */
export function sameDuration(a: DurationDraft, b: DurationDraft): boolean {
  const x = parseDuration(a);
  const y = parseDuration(b);
  if (x.ok && y.ok) return x.value === y.value;
  return a.minutes === b.minutes && a.seconds === b.seconds;
}

/** A stored time as the two inputs show it: "30" and "05". */
export function durationDraftOf(seconds: number | null): DurationDraft {
  if (seconds === null) return { minutes: "", seconds: "" };
  return { minutes: String(Math.floor(seconds / 60)), seconds: String(seconds % 60).padStart(2, "0") };
}

/**
 * A distance input in km into metres: empty is "not entered" (`null`); more
 * than 0, at most 1000 km, and at most 2 decimals (0.01 km = 10 m, spec 6.2).
 */
export function parseDistance(text: string): Parsed<number | null> {
  const normalized = normalizeNumber(text);
  if (normalized === "") return { ok: true, value: null };
  if (!NUMBER.test(normalized)) return { ok: false, problem: "format" };
  const km = Number(normalized);
  if (km < 0) return { ok: false, problem: "min" };
  if (km === 0) return { ok: false, problem: "positive" };
  if (km > DISTANCE_MAX_KM) return { ok: false, problem: "max" };
  const hundredths = Math.round(km * 100);
  if (Math.abs(km * 100 - hundredths) > 1e-6) return { ok: false, problem: "distancePrecision" };
  return { ok: true, value: hundredths * 10 };
}

/** Metres as the km input shows them: 5250 → "5.25". */
export const distanceText = (metres: number | null): string => (metres === null ? "" : String(metres / 1000));

/** Seconds per km, rounded to whole seconds; `null` without both a time and a distance (spec 6.2). */
export function paceOf(durationSeconds: number | null, distanceM: number | null): number | null {
  if (durationSeconds === null || distanceM === null || distanceM === 0) return null;
  return Math.round((durationSeconds * 1000) / distanceM);
}

/** A bodyweight set's extra load: one mode at a time, so added and assistance weight can never both be entered (spec 6.2). */
export type LoadMode = "none" | "added" | "assistance";
export type LoadDraft = { mode: LoadMode; value: string };

export function loadOf(set: Pick<WorkoutSet, "addedWeightKg" | "assistanceWeightKg">): LoadDraft {
  if (set.addedWeightKg !== null) return { mode: "added", value: String(set.addedWeightKg) };
  if (set.assistanceWeightKg !== null) return { mode: "assistance", value: String(set.assistanceWeightKg) };
  return { mode: "none", value: "" };
}

/** Both keys every time, the unused one `null`: a mode switch is one request that cannot leave both set. */
export function loadBody(draft: LoadDraft): Parsed<{ addedWeightKg: number | null; assistanceWeightKg: number | null }> {
  if (draft.mode === "none") return { ok: true, value: { addedWeightKg: null, assistanceWeightKg: null } };
  const parsed = parseWeight(draft.value, "positive");
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    value: draft.mode === "added" ? { addedWeightKg: parsed.value, assistanceWeightKg: null } : { addedWeightKg: null, assistanceWeightKg: parsed.value },
  };
}

/** The body of `POST .../sets` that copies one target set into the results (spec 6.5). */
export function copyBody(target: TargetSet, recordMode: RecordMode): Record<string, unknown> {
  if (recordMode === "cardio") return { kind: "working", durationSeconds: target.durationSeconds, distanceM: target.distanceM };
  if (recordMode === "bodyweight") {
    return { kind: "working", reps: target.reps, addedWeightKg: target.addedWeightKg, assistanceWeightKg: target.assistanceWeightKg };
  }
  return { kind: "working", weightKg: target.weightKg, reps: target.reps };
}

/** `ids` with `id` swapped with its neighbour, or `null` when it cannot move that way. */
export function moveId(ids: readonly string[], id: string, delta: -1 | 1): string[] | null {
  const index = ids.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= ids.length) return null;
  const next = [...ids];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

type JobLike = { slot: string; status: "queued" | "sending" | "failed" | "invalid" | "conflict" | "rejected"; error?: ApiErrorInfo };

/** What an input of the session reports to the completion gate: its save state, and how to save it now. */
export type GateField = { slot: string; state: string; submit: () => void };

export type CompletionGate = {
  /** Changes waiting for the user: unsent after a failure, refused, in conflict, or an input with a field error. Distinct slots. */
  blocking: number;
  /** Changes queued or sending: their outcome decides whether completing may be sent. */
  inFlight: number;
  /** Inputs typed but not yet handed to the queue (autosave pending): saved first. */
  dirty: GateField[];
};

/**
 * Whether the session may be completed now (spec 6.6, 13). It is checked
 * right before the completion is sent, after every earlier change of the
 * session has settled: a refused earlier change (409, 422...) blocks it, as
 * does an input with a field error; inputs still waiting for their autosave
 * are saved first, and changes on their way are waited for.
 */
export function completionGate(jobs: readonly JobLike[], prefix: string, completeSlot: string, fields: readonly GateField[] = []): CompletionGate {
  const blocking = new Set<string>();
  let inFlight = 0;
  for (const job of jobs) {
    if (!job.slot.startsWith(prefix) || job.slot === completeSlot) continue;
    if (job.status === "queued" || job.status === "sending") inFlight += 1;
    else blocking.add(job.slot);
  }
  const dirty: GateField[] = [];
  for (const field of fields) {
    if (field.state === "validationError") blocking.add(field.slot);
    else if (field.state === "editing") dirty.push(field);
  }
  return { blocking: blocking.size, inFlight, dirty };
}

/** A start refused because a session is already in progress (409 `active_session_exists`, B-012). */
export function startConflictOf(jobs: readonly JobLike[], slot: string): boolean {
  return jobs.some((job) => job.slot === slot && job.status === "rejected" && job.error?.code === "active_session_exists");
}

/** Plain progress (no action to take), shown once for the whole set rather than once per value. */
export const ROW_STATES: readonly SaveState[] = ["editing", "saving", "saved"];

/**
 * The progress of a set's values as one status: "Saving…" while any is being
 * saved, else "Unsaved changes", else "Saved" — so a set whose weight, reps and kind
 * were saved one by one says "Saved" once, not three times (QA-4). Idle
 * while any value needs the user (its own status below has the action).
 */
export function setRowState(states: readonly SaveState[]): SaveState {
  if (states.some((state) => state !== "idle" && !ROW_STATES.includes(state))) return "idle";
  for (const state of ["saving", "editing", "saved"] as const) if (states.includes(state)) return state;
  return "idle";
}

// ---------------------------------------------------------------------------
// Start and duration (WK-6, DESIGN-7 2.3)

/** The duration the user entered, in seconds, or `null` (not entered). */
export function enteredDuration(session: Pick<WorkoutSession, "durationSeconds" | "durationSource">): number | null {
  return session.durationSource === "entered" ? session.durationSeconds : null;
}

/**
 * The duration to show: the entered one, else a cardio-only session's cardio
 * total, else `null` (`effectiveDuration`, the API's definition), from the
 * session's current exercises, so it follows cardio edits at once.
 */
export function sessionDuration(session: WorkoutSession): { seconds: number; source: DurationSource } | null {
  return effectiveDuration(enteredDuration(session), session.exercises);
}

/** Whole minutes 1–1440 (the API's 60–86,400 seconds). */
export const DURATION_MIN_MINUTES = SESSION_DURATION_MIN_SECONDS / 60;
export const DURATION_MAX_MINUTES = SESSION_DURATION_MAX_SECONDS / 60;

/** Minutes as the duration field shows them: seconds floored to whole minutes (40:15 → "40"). */
export const minutesText = (seconds: number | null): string => (seconds === null ? "" : String(Math.floor(seconds / 60)));

/**
 * The duration field in seconds: empty is "not entered" (`null`); otherwise a
 * whole number of minutes 1–1440 (full-width digits read as ASCII). Anything
 * else is refused, never rounded.
 */
export function parseDurationMinutes(text: string): { ok: true; value: number | null } | { ok: false } {
  const normalized = normalizeNumber(text);
  if (normalized === "") return { ok: true, value: null };
  if (!/^\d+$/.test(normalized)) return { ok: false };
  const minutes = Number(normalized);
  if (minutes < DURATION_MIN_MINUTES || minutes > DURATION_MAX_MINUTES) return { ok: false };
  return { ok: true, value: minutes * 60 };
}

/** The 開始 pair as typed: a local date (YYYY-MM-DD) and time (HH:MM) in the user's time-zone setting. */
export type StartDraft = { date: string; time: string };

/** A start as the pair shows it, in `timeZone` (the profile's, never the device's). */
export function startDraftOf(startedAt: string, timeZone: string): StartDraft {
  const instant = new Date(startedAt);
  return { date: toLocalDate(instant, timeZone), time: localTimeOf(instant, timeZone) };
}

/** How far ahead of this device's clock a start may be (the API's `CLOCK_SKEW_MS`). */
const START_SKEW_MS = 60_000;

export type StartProblem = "startRequired" | "startFuture";

/**
 * The instant of a typed start (seconds 0) in `timeZone`: both parts are
 * needed, and it may not be later than now (with the API's skew).
 */
export function parseStart(draft: StartDraft, timeZone: string, now: number = Date.now()): { ok: true; value: string } | { ok: false; problem: StartProblem; parts: Array<keyof StartDraft> } {
  const missing = (["date", "time"] as const).filter((part) => draft[part].trim() === "");
  if (missing.length > 0) return { ok: false, problem: "startRequired", parts: missing };
  let instant: Date;
  try {
    instant = localDateTimeToInstant(draft.date, draft.time, timeZone);
  } catch {
    return { ok: false, problem: "startRequired", parts: ["date", "time"] };
  }
  // The part that makes it future: the day when it is after today, else the time (DESIGN review WK-6).
  if (instant.getTime() > now + START_SKEW_MS) return { ok: false, problem: "startFuture", parts: compareDate(draft.date, todayIn(timeZone, new Date(now))) > 0 ? ["date"] : ["time"] };
  return { ok: true, value: instant.toISOString() };
}
