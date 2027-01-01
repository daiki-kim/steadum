import { z } from "zod";

import { idParam, int4Field, versionField } from "@/server/http";
import type { RecordMode, SideMultiplier } from "@/shared/exercises";
import { isValidLocalDate } from "@/shared/time";
import { SESSION_DURATION_MAX_SECONDS, SESSION_DURATION_MIN_SECONDS, SET_KINDS, type DurationSource, type SetKind } from "@/shared/workouts";

/** Limits of a session (B-012). */
export const SESSION_NAME_MAX = 100;
export const SESSION_NOTE_MAX = 1000;
export const SESSION_EXERCISES_MAX = 50;
export const SETS_PER_EXERCISE_MAX = 50;
/** Upper bound of every weight field, kg. Far inside numeric(7,3). */
export const SET_WEIGHT_MAX_KG = 1000;
export const SET_REPS_MAX = 1000;
/** Longest cardio entry: 24 hours, in seconds (WK-3). */
export const SET_DURATION_MAX_SECONDS = 86_400;
/** Longest cardio distance: 1000 km, in metres (WK-3). */
export const SET_DISTANCE_MAX_M = 1_000_000;
/** Distance precision: 0.01 km (spec 6.2), so metres in steps of 10. */
export const SET_DISTANCE_STEP_M = 10;

/** Empty is allowed: an unnamed session (the screen shows a localized fallback). */
const name = z
  .string()
  .trim()
  .max(SESSION_NAME_MAX, { error: `Must be at most ${SESSION_NAME_MAX} characters.` });

/** Free text; `""` is "no note" (NOT NULL column, so `null` is refused). */
const note = z.string().max(SESSION_NOTE_MAX, { error: `Must be at most ${SESSION_NOTE_MAX} characters.` });

/** Gram precision: at most three decimal places (refused, never rounded). */
function hasGramPrecision(value: number): boolean {
  const scaled = value * 1000;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

const kg = (min: "zero" | "positive") => {
  const base = z.number().max(SET_WEIGHT_MAX_KG, { error: `Must be at most ${SET_WEIGHT_MAX_KG}.` });
  return (min === "zero" ? base.min(0, { error: "Must not be negative." }) : base.positive({ error: "Must be greater than 0." })).refine(
    hasGramPrecision,
    { error: "Must have at most three decimal places." },
  );
};

const setValues = {
  kind: z.enum(SET_KINDS),
  /** Weighted: total (or per-side) weight. Must be null for bodyweight exercises. */
  weightKg: kg("zero").nullable(),
  reps: int4Field.min(0, { error: "Must not be negative." }).max(SET_REPS_MAX, { error: `Must be at most ${SET_REPS_MAX}.` }).nullable(),
  /** Bodyweight: added load. Positive; never together with `assistanceWeightKg`. */
  addedWeightKg: kg("positive").nullable(),
  /** Bodyweight: assistance. Positive; never together with `addedWeightKg`. */
  assistanceWeightKg: kg("positive").nullable(),
  /** Cardio: the time of the entry in whole seconds (it counts as recorded only with one). Must be null for strength. */
  durationSeconds: z
    .int({ error: "Must be a whole number of seconds." })
    .min(1, { error: "Must be greater than 0." })
    .max(SET_DURATION_MAX_SECONDS, { error: `Must be at most ${SET_DURATION_MAX_SECONDS}.` })
    .nullable(),
  /** Cardio: the optional distance in metres, in 0.01 km (10 m) steps. Must be null for strength. */
  distanceM: z
    .int({ error: "Must be a whole number of metres." })
    .min(SET_DISTANCE_STEP_M, { error: "Must be greater than 0." })
    .max(SET_DISTANCE_MAX_M, { error: `Must be at most ${SET_DISTANCE_MAX_M}.` })
    .multipleOf(SET_DISTANCE_STEP_M, { error: "Must be in steps of 0.01 km (10 m)." })
    .nullable(),
};

/**
 * Keys spec 6.2 says a cardio entry never records (calories, heart rate,
 * route, GPS). Named here so each is refused on its own field rather than as
 * an anonymous unknown key (GAP-12); strict parsing refuses any other key.
 */
export const UNTRACKED_CARDIO_KEYS = ["calories", "caloriesBurned", "heartRate", "avgHeartRate", "route", "gps", "polyline"] as const;

const untracked = Object.fromEntries(
  UNTRACKED_CARDIO_KEYS.map((key) => [key, z.never({ error: "Not recorded: calories, heart rate, route and GPS are out of scope." }).optional()]),
) as Record<(typeof UNTRACKED_CARDIO_KEYS)[number], z.ZodOptional<z.ZodNever>>;

const isoInstant = z.iso.datetime({ offset: true, error: "Must be an ISO 8601 date-time with an offset." });

/** Ids of children in their new display order (sessions' exercises, an exercise's sets). */
const order = z
  .array(idParam)
  .refine((ids) => new Set(ids).size === ids.length, { error: "Must not repeat an id." });

/**
 * `POST /api/v1/workout-sessions`: start an empty session, or one from a
 * template (its exercises are snapshotted in order). Strict: unknown keys are 422.
 */
export const startSessionSchema = z.strictObject({
  templateId: idParam.optional(),
  name: name.optional(),
  /**
   * The owner's local date to log the session on (WK-6): that date at the
   * current local clock time. Today is the same as omitting it; a later date is 422.
   */
  startedOn: z.string({ error: "Must be a date (YYYY-MM-DD)." }).refine(isValidLocalDate, { error: "Must be a date (YYYY-MM-DD)." }).optional(),
});

/** An entered duration: whole seconds, 60 to 86,400 (the screen sends minutes × 60); `null` clears it. */
const sessionDuration = z
  .int({ error: "Must be a whole number of seconds." })
  .min(SESSION_DURATION_MIN_SECONDS, { error: `Must be at least ${SESSION_DURATION_MIN_SECONDS}.` })
  .max(SESSION_DURATION_MAX_SECONDS, { error: `Must be at most ${SESSION_DURATION_MAX_SECONDS}.` })
  .nullable();

/**
 * `PATCH /api/v1/workout-sessions/[id]`. Omitted keys keep their value.
 * `status: "completed"` completes the session (spec 6.6); `exerciseOrder`
 * reorders its exercises; `startedAt` / `endedAt` correct the times;
 * `durationSeconds` is the entered duration (`null`: not entered, WK-6).
 */
export const updateSessionSchema = z.strictObject({
  version: versionField,
  name: name.optional(),
  note: note.optional(),
  durationSeconds: sessionDuration.optional(),
  status: z.literal("completed").optional(),
  startedAt: isoInstant.optional(),
  endedAt: isoInstant.optional(),
  exerciseOrder: order.max(SESSION_EXERCISES_MAX).optional(),
});

/** `POST /api/v1/workout-sessions/[id]/exercises`. The same exercise may be added more than once. */
export const addExerciseSchema = z.strictObject({
  exerciseId: idParam,
});

/** `PATCH /api/v1/workout-sessions/[id]/exercises/[sessionExerciseId]`: reorders its sets. */
export const updateSessionExerciseSchema = z.strictObject({
  version: versionField,
  setOrder: order.max(SETS_PER_EXERCISE_MAX).optional(),
});

/** `POST .../sets`. Every value may be omitted (an empty set, filled in by later PATCHes). */
export const addSetSchema = z.strictObject({
  kind: setValues.kind.default("working"),
  weightKg: setValues.weightKg.default(null),
  reps: setValues.reps.default(null),
  addedWeightKg: setValues.addedWeightKg.default(null),
  assistanceWeightKg: setValues.assistanceWeightKg.default(null),
  durationSeconds: setValues.durationSeconds.default(null),
  distanceM: setValues.distanceM.default(null),
  ...untracked,
});

/** `PATCH .../sets/[setId]`. Omitted keys keep their value; `null` clears it. */
export const updateSetSchema = z.strictObject({
  version: versionField,
  kind: setValues.kind.optional(),
  weightKg: setValues.weightKg.optional(),
  reps: setValues.reps.optional(),
  addedWeightKg: setValues.addedWeightKg.optional(),
  assistanceWeightKg: setValues.assistanceWeightKg.optional(),
  durationSeconds: setValues.durationSeconds.optional(),
  distanceM: setValues.distanceM.optional(),
  ...untracked,
});

/**
 * Body of every DELETE here: the version of the row the path names, in the
 * JSON body (not the query), so the client's version chain (keyed by path
 * and body `version`) carries it from a PATCH queued before it.
 */
export const deleteSchema = z.strictObject({ version: versionField });

/** `GET /api/v1/workout-sessions?date=YYYY-MM-DD`: the sessions started on that day in the owner's time zone. */
export const listSessionsQuerySchema = z.object({
  date: z.string().refine(isValidLocalDate, { error: "Must be a date (YYYY-MM-DD)." }),
});

export type StartSession = z.output<typeof startSessionSchema>;
export type UpdateSession = z.output<typeof updateSessionSchema>;
export type AddExercise = z.output<typeof addExerciseSchema>;
export type UpdateSessionExercise = z.output<typeof updateSessionExerciseSchema>;
export type AddSet = z.output<typeof addSetSchema>;
export type UpdateSet = z.output<typeof updateSetSchema>;
export type DeleteBody = z.output<typeof deleteSchema>;
export type ListSessionsQuery = z.output<typeof listSessionsQuerySchema>;

export type WorkoutSet = {
  id: string;
  kind: SetKind;
  weightKg: number | null;
  reps: number | null;
  addedWeightKg: number | null;
  assistanceWeightKg: number | null;
  /** Cardio only (else null): seconds, and metres in 10 m steps. */
  durationSeconds: number | null;
  distanceM: number | null;
  version: number;
};

/** An exercise of a session: a snapshot of the catalog row taken when it was added. */
export type SessionExercise = {
  id: string;
  /** The catalog exercise, or `null` once it no longer exists (the snapshot stays). */
  exerciseId: string | null;
  name: string;
  recordMode: RecordMode;
  sideMultiplier: SideMultiplier;
  /** In display order. */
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
  /** The completion time; not a duration (WK-6: the start may be edited past it). */
  endedAt: string | null;
  /**
   * The effective duration in seconds (WK-6, `effectiveDuration`): the entered
   * one, else a cardio-only session's cardio total, else `null`.
   */
  durationSeconds: number | null;
  /** Where `durationSeconds` comes from; `null` with it. */
  durationSource: DurationSource | null;
  /** In display order. */
  exercises: SessionExercise[];
  version: number;
};
