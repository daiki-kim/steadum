import { describe, expect, it } from "vitest";

import { catalogExercises } from "@/server/db/seed-data/exercises";
import { EQUIPMENT, EXERCISE_CATEGORIES, RECORD_MODES, SIDE_MULTIPLIERS } from "@/server/db/tables/enums";
import {
  EXERCISE_CATEGORIES as SHARED_CATEGORIES,
  EQUIPMENT as SHARED_EQUIPMENT,
  isMuscleTag,
  MUSCLE_TAGS,
  RECORD_MODES as SHARED_RECORD_MODES,
  SIDE_MULTIPLIERS as SHARED_SIDE_MULTIPLIERS,
} from "@/shared/exercises";

describe("shared exercise vocabulary", () => {
  it("lists exactly the muscle tags the common catalog uses, without repeats", () => {
    const used = new Set(catalogExercises.flatMap((exercise) => exercise.muscleTags));
    expect(new Set(MUSCLE_TAGS)).toEqual(used);
    expect(new Set(MUSCLE_TAGS).size).toBe(MUSCLE_TAGS.length);
  });

  it("tells known tags from unknown ones", () => {
    expect(isMuscleTag("quadriceps")).toBe(true);
    expect(isMuscleTag("pinky")).toBe(false);
    expect(isMuscleTag("toString")).toBe(false);
  });

  it("matches the value sets the database enforces", () => {
    expect(SHARED_CATEGORIES).toEqual(EXERCISE_CATEGORIES);
    expect(SHARED_EQUIPMENT).toEqual(EQUIPMENT);
    expect(SHARED_RECORD_MODES).toEqual(RECORD_MODES);
    expect(SHARED_SIDE_MULTIPLIERS).toEqual(SIDE_MULTIPLIERS);
  });
});
