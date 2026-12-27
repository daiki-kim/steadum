import { z } from "zod";

import { versionField } from "@/server/http";
import {
  EQUIPMENT,
  EXERCISE_CATEGORIES,
  EXERCISE_NAME_MAX,
  isMuscleTag,
  MUSCLE_TAGS,
  RECORD_MODES,
  sideMultiplierFits,
} from "@/shared/exercises";

const name = z
  .string()
  .trim()
  .min(1, { error: "Must not be blank." })
  .max(EXERCISE_NAME_MAX, { error: `Must be at most ${EXERCISE_NAME_MAX} characters.` });

const muscleTags = z
  .array(z.string().refine(isMuscleTag, { error: "Unknown muscle tag." }))
  .max(MUSCLE_TAGS.length)
  .refine((tags) => new Set(tags).size === tags.length, { error: "Must not repeat a tag." });

const sideMultiplier = z.union([z.literal(1), z.literal(2)], { error: "Must be 1 or 2." });

const fields = {
  name,
  category: z.enum(EXERCISE_CATEGORIES),
  muscleTags,
  equipment: z.enum(EQUIPMENT),
  recordMode: z.enum(RECORD_MODES),
  sideMultiplier,
};

/** Cardio has no sides (WK-3). */
export const CARDIO_SIDE_ERROR = "Cardio exercises have one side.";

/**
 * `POST /api/v1/exercises`. Strict: a client cannot set the owner, a catalog
 * slug or create an archived exercise. A cardio exercise has side multiplier 1.
 */
export const createExerciseSchema = z
  .strictObject({
    ...fields,
    muscleTags: muscleTags.default([]),
    sideMultiplier: sideMultiplier.default(1),
  })
  .refine((value) => sideMultiplierFits(value.recordMode, value.sideMultiplier), { error: CARDIO_SIDE_ERROR, path: ["sideMultiplier"] });

/**
 * `PATCH /api/v1/exercises/[id]`. Omitted keys keep their value; `muscleTags:
 * []` clears the tags; `archived` archives (`true`) or restores (`false`).
 * `version` is the version the edit is based on.
 */
export const updateExerciseSchema = z.strictObject({
  version: versionField,
  name: name.optional(),
  category: fields.category.optional(),
  muscleTags: muscleTags.optional(),
  equipment: fields.equipment.optional(),
  recordMode: fields.recordMode.optional(),
  sideMultiplier: sideMultiplier.optional(),
  archived: z.boolean().optional(),
});

export type CreateExercise = z.output<typeof createExerciseSchema>;
export type UpdateExercise = z.output<typeof updateExerciseSchema>;

/** `GET /api/v1/exercises?category=&equipment=&includeArchived=true`. */
export const listExercisesQuerySchema = z.object({
  category: z.enum(EXERCISE_CATEGORIES).optional(),
  equipment: z.enum(EQUIPMENT).optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
});

export type ListExercisesQuery = z.output<typeof listExercisesQuerySchema>;

/** The representation every exercise route returns; defined in shared code so screens can use it. */
export type { Exercise } from "@/shared/exercises";
