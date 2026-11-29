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
import { hasResult, setVolume, type SetKind } from "@/shared/workouts";

export type WorkoutSet = {
  id: string;
  kind: SetKind;
  weightKg: number | null;
  reps: number | null;
  addedWeightKg: number | null;
  assistanceWeightKg: number | null;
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
  durationSeconds: number | null;
  exercises: SessionExercise[];
  version: number;
};

export type TargetSet = { weightKg: number | null; reps: number | null; addedWeightKg: number | null; assistanceWeightKg: number | null };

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

export type SessionStats = { exercises: number; workingSets: number; volumeKg: number; bodyweightReps: number };

/** The summary of a session: recorded working sets, weighted volume (spec 6.7) and bodyweight reps; warm-ups excluded. */
export function sessionStats(session: WorkoutSession): SessionStats {
  let volumeGrams = 0;
  let bodyweightReps = 0;
  for (const entry of session.exercises) {
    for (const set of entry.sets) {
      if (set.kind !== "working") continue;
      if (entry.recordMode === "bodyweight") bodyweightReps += set.reps ?? 0;
      else volumeGrams += Math.round((setVolume(set, entry.sideMultiplier) ?? 0) * 1000);
    }
  }
  return { exercises: session.exercises.length, workingSets: recordedWorkingSets(session), volumeKg: volumeGrams / 1000, bodyweightReps };
}

export type ParseProblem = "format" | "min" | "max" | "positive" | "precision" | "integer";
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
