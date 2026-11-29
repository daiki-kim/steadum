import { z } from "zod";

import { idParam, versionField } from "@/server/http";
import type { Equipment, ExerciseCategory, RecordMode, SideMultiplier } from "@/shared/exercises";

/** Limits of a template (B-011). */
export const TEMPLATE_NAME_MAX = 100;
export const TEMPLATE_NOTE_MAX = 1000;
export const TEMPLATE_EXERCISES_MAX = 50;

const name = z
  .string()
  .trim()
  .min(1, { error: "Must not be blank." })
  .max(TEMPLATE_NAME_MAX, { error: `Must be at most ${TEMPLATE_NAME_MAX} characters.` });

/** Free text; `""` is "no note" (the column is NOT NULL, so `null` is refused rather than guessed). */
const note = z.string().max(TEMPLATE_NOTE_MAX, { error: `Must be at most ${TEMPLATE_NOTE_MAX} characters.` });

/**
 * The template's exercises in display order: ids only. A template carries no
 * weights, reps or set counts (spec 6.3), so there is nothing else to send.
 */
const exerciseIds = z
  .array(idParam)
  .max(TEMPLATE_EXERCISES_MAX, { error: `Must have at most ${TEMPLATE_EXERCISES_MAX} exercises.` })
  .refine((ids) => new Set(ids).size === ids.length, { error: "Must not repeat an exercise." });

/** `POST /api/v1/workout-templates`. Strict: unknown keys (weights, reps, owner…) are 422, not dropped. */
export const createTemplateSchema = z.strictObject({
  name,
  note: note.default(""),
  exerciseIds: exerciseIds.default([]),
});

/**
 * `PATCH /api/v1/workout-templates/[id]`. Omitted keys keep their value;
 * `exerciseIds` replaces the whole ordered list (`[]` clears it); `note: ""`
 * clears the note; `archived` archives (`true`) or restores (`false`).
 */
export const updateTemplateSchema = z.strictObject({
  version: versionField,
  name: name.optional(),
  note: note.optional(),
  exerciseIds: exerciseIds.optional(),
  archived: z.boolean().optional(),
});

export type CreateTemplate = z.output<typeof createTemplateSchema>;
export type UpdateTemplate = z.output<typeof updateTemplateSchema>;

/** `GET /api/v1/workout-templates?includeArchived=true`. */
export const listTemplatesQuerySchema = z.object({
  includeArchived: z.enum(["true", "false"]).optional(),
});

export type ListTemplatesQuery = z.output<typeof listTemplatesQuerySchema>;

/** An exercise of a template, as the catalog currently describes it (a template is a definition, not a record). */
export type TemplateExercise = {
  exerciseId: string;
  name: string;
  category: ExerciseCategory;
  equipment: Equipment;
  recordMode: RecordMode;
  sideMultiplier: SideMultiplier;
  common: boolean;
  archived: boolean;
};

export type Template = {
  id: string;
  name: string;
  note: string;
  /** In display order. */
  exercises: TemplateExercise[];
  archived: boolean;
  version: number;
};
