import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { createdAt, id, kg, oneOf, timestamptz, updatedAt, version } from "./columns";
import { EQUIPMENT, EXERCISE_CATEGORIES, RECORD_MODES, SET_KINDS, WORKOUT_SESSION_STATUSES } from "./enums";
import { catalogOwnerId, ownerId } from "./users";

/**
 * Exercise catalog (spec 6.1). `owner_id IS NULL` rows are the shared presets,
 * identified by `catalog_slug`; everything else belongs to one user.
 */
export const exercises = pgTable(
  "exercises",
  {
    id: id(),
    ownerId: catalogOwnerId(),
    catalogSlug: text("catalog_slug"),
    /**
     * Display name, shown as is in every UI language: presets are English,
     * an owner's exercise keeps the name the owner gave it (UX-2).
     */
    name: text("name").notNull(),
    category: text("category", { enum: EXERCISE_CATEGORIES }).notNull(),
    muscleTags: text("muscle_tags").array().notNull().default(sql`'{}'::text[]`),
    equipment: text("equipment", { enum: EQUIPMENT }).notNull(),
    recordMode: text("record_mode", { enum: RECORD_MODES }).notNull(),
    sideMultiplier: smallint("side_multiplier").notNull().default(1),
    archivedAt: timestamptz("archived_at"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("exercise_category_valid", oneOf(t.category, EXERCISE_CATEGORIES)),
    check("exercise_equipment_valid", oneOf(t.equipment, EQUIPMENT)),
    check("exercise_record_mode_valid", oneOf(t.recordMode, RECORD_MODES)),
    check("exercise_side_multiplier_valid", sql`${t.sideMultiplier} IN (1, 2)`),
    check("exercise_cardio_one_side", sql`${t.recordMode} <> 'cardio' OR ${t.sideMultiplier} = 1`),
    check("exercise_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    check("exercise_catalog_slug_only_common", sql`(${t.ownerId} IS NULL) = (${t.catalogSlug} IS NOT NULL)`),
    uniqueIndex("exercise_catalog_slug_unique").on(t.catalogSlug).where(sql`${t.ownerId} IS NULL`),
    index("exercises_owner_idx").on(t.ownerId),
  ],
);

export const workoutTemplates = pgTable(
  "workout_templates",
  {
    id: id(),
    ownerId: ownerId(),
    name: text("name").notNull(),
    note: text("note").notNull().default(""),
    archivedAt: timestamptz("archived_at"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("workout_template_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    unique("workout_template_id_owner_unique").on(t.id, t.ownerId),
    index("workout_templates_owner_idx").on(t.ownerId),
  ],
);

/** Ordered exercises of a template. No weights, reps or set counts (spec 6.3). */
export const workoutTemplateExercises = pgTable(
  "workout_template_exercises",
  {
    id: id(),
    ownerId: ownerId(),
    templateId: uuid("template_id").notNull(),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (t) => [
    // Composite FK: a template's rows can only belong to the template's owner.
    foreignKey({
      name: "workout_template_exercise_template_fk",
      columns: [t.templateId, t.ownerId],
      foreignColumns: [workoutTemplates.id, workoutTemplates.ownerId],
    }).onDelete("cascade"),
    check("workout_template_exercise_position_non_negative", sql`${t.position} >= 0`),
    unique("workout_template_exercise_position_unique").on(t.templateId, t.position),
    index("workout_template_exercises_exercise_idx").on(t.exerciseId),
  ],
);

/**
 * One training session (spec 6.4). `started_at` is editable (it may end up
 * after `ended_at`, the completion time, which no figure reads); the
 * duration is the user's entry in `duration_seconds` (NULL = not entered),
 * never end − start (WK-6).
 */
export const workoutSessions = pgTable(
  "workout_sessions",
  {
    id: id(),
    ownerId: ownerId(),
    templateId: uuid("template_id").references(() => workoutTemplates.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    note: text("note").notNull().default(""),
    status: text("status", { enum: WORKOUT_SESSION_STATUSES }).notNull(),
    startedAt: timestamptz("started_at").notNull(),
    endedAt: timestamptz("ended_at"),
    /** Entered duration in seconds (whole minutes from the screen), 60–86,400; NULL = not entered (WK-6). */
    durationSeconds: integer("duration_seconds"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("workout_session_status_valid", oneOf(t.status, WORKOUT_SESSION_STATUSES)),
    check("workout_session_ended_iff_completed", sql`(${t.status} = 'completed') = (${t.endedAt} IS NOT NULL)`),
    check("workout_session_duration_range", sql`${t.durationSeconds} IS NULL OR ${t.durationSeconds} BETWEEN 60 AND 86400`),
    uniqueIndex("workout_one_active_per_owner").on(t.ownerId).where(sql`${t.status} = 'active'`),
    unique("workout_session_id_owner_unique").on(t.id, t.ownerId),
    index("workout_sessions_owner_started_idx").on(t.ownerId, t.startedAt),
  ],
);

/**
 * An exercise inside a session, with a snapshot of the exercise as it was
 * when added, so later catalog edits or archiving do not change history.
 */
export const workoutSessionExercises = pgTable(
  "workout_session_exercises",
  {
    id: id(),
    ownerId: ownerId(),
    sessionId: uuid("session_id").notNull(),
    exerciseId: uuid("exercise_id").references(() => exercises.id, { onDelete: "set null" }),
    position: integer("position").notNull(),
    nameSnapshot: text("name_snapshot").notNull(),
    recordModeSnapshot: text("record_mode_snapshot", { enum: RECORD_MODES }).notNull(),
    sideMultiplierSnapshot: smallint("side_multiplier_snapshot").notNull(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: "workout_session_exercise_session_fk",
      columns: [t.sessionId, t.ownerId],
      foreignColumns: [workoutSessions.id, workoutSessions.ownerId],
    }).onDelete("cascade"),
    check("workout_session_exercise_record_mode_valid", oneOf(t.recordModeSnapshot, RECORD_MODES)),
    check("workout_session_exercise_side_multiplier_valid", sql`${t.sideMultiplierSnapshot} IN (1, 2)`),
    check("workout_session_exercise_cardio_one_side", sql`${t.recordModeSnapshot} <> 'cardio' OR ${t.sideMultiplierSnapshot} = 1`),
    check("workout_session_exercise_position_non_negative", sql`${t.position} >= 0`),
    unique("workout_session_exercise_position_unique").on(t.sessionId, t.position),
    unique("workout_session_exercise_id_owner_unique").on(t.id, t.ownerId),
    index("workout_session_exercises_exercise_idx").on(t.exerciseId),
    index("workout_session_exercises_owner_exercise_idx").on(t.ownerId, t.exerciseId),
  ],
);

/**
 * One set (spec 6.2). Values are nullable so an in-progress set can be saved
 * before it is filled in; "has a result" is decided by the API layer.
 *
 * A cardio entry is a set with `duration_seconds` and an optional
 * `distance_m` (metres in 10 m = 0.01 km steps) and no strength values; it is
 * always a working set (WK-3). Which values a set may hold depends on the
 * record mode of its session exercise, which the API checks; the CHECKs here
 * only keep the two kinds of values apart.
 */
export const workoutSets = pgTable(
  "workout_sets",
  {
    id: id(),
    ownerId: ownerId(),
    sessionExerciseId: uuid("session_exercise_id").notNull(),
    position: integer("position").notNull(),
    kind: text("kind", { enum: SET_KINDS }).notNull().default("working"),
    weightKg: kg("weight_kg"),
    reps: integer("reps"),
    addedWeightKg: kg("added_weight_kg"),
    assistanceWeightKg: kg("assistance_weight_kg"),
    durationSeconds: integer("duration_seconds"),
    distanceM: integer("distance_m"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: "workout_set_session_exercise_fk",
      columns: [t.sessionExerciseId, t.ownerId],
      foreignColumns: [workoutSessionExercises.id, workoutSessionExercises.ownerId],
    }).onDelete("cascade"),
    check("workout_set_kind_valid", oneOf(t.kind, SET_KINDS)),
    check("workout_set_position_non_negative", sql`${t.position} >= 0`),
    check("workout_set_weight_non_negative", sql`${t.weightKg} >= 0`),
    check("workout_set_reps_non_negative", sql`${t.reps} >= 0`),
    check("workout_set_added_weight_positive", sql`${t.addedWeightKg} > 0`),
    check("workout_set_assistance_weight_positive", sql`${t.assistanceWeightKg} > 0`),
    check("workout_set_added_xor_assistance", sql`${t.addedWeightKg} IS NULL OR ${t.assistanceWeightKg} IS NULL`),
    check("workout_set_duration_positive", sql`${t.durationSeconds} > 0`),
    check("workout_set_distance_positive", sql`${t.distanceM} > 0`),
    check("workout_set_distance_precision", sql`${t.distanceM} % 10 = 0`),
    check(
      "workout_set_cardio_or_strength",
      sql`(${t.durationSeconds} IS NULL AND ${t.distanceM} IS NULL) OR (${t.weightKg} IS NULL AND ${t.reps} IS NULL AND ${t.addedWeightKg} IS NULL AND ${t.assistanceWeightKg} IS NULL)`,
    ),
    check("workout_set_cardio_working", sql`(${t.durationSeconds} IS NULL AND ${t.distanceM} IS NULL) OR ${t.kind} = 'working'`),
    unique("workout_set_position_unique").on(t.sessionExerciseId, t.position),
  ],
);
