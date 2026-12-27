import { describe, expect, it } from "vitest";

import { catalogs } from "@/i18n/messages";
import { EQUIPMENT, EXERCISE_CATEGORIES, MUSCLE_TAGS, RECORD_MODES } from "@/shared/exercises";

const { ja, en } = catalogs;

import { MUSCLE_TAG_GROUPS } from "./labels";

describe("exercise vocabulary labels", () => {
  it("lists every muscle tag exactly once in the form's groups", () => {
    const grouped = MUSCLE_TAG_GROUPS.flatMap((group) => group.tags);
    expect([...grouped].sort()).toEqual([...MUSCLE_TAGS].sort());
  });

  it.each([
    ["ja", ja],
    ["en", en],
  ])("has a %s label for every category, equipment, record mode and muscle tag", (_, catalog) => {
    const labels = catalog.exercises;
    expect(Object.keys(labels.category).sort()).toEqual([...EXERCISE_CATEGORIES].sort());
    expect(Object.keys(labels.equipment).sort()).toEqual([...EQUIPMENT].sort());
    expect(Object.keys(labels.recordMode).sort()).toEqual([...RECORD_MODES].sort());
    expect(Object.keys(labels.recordModeHint).sort()).toEqual([...RECORD_MODES].sort());
    expect(Object.keys(labels.muscle).sort()).toEqual([...MUSCLE_TAGS].sort());
  });

  it("names the cardio category and record format 有酸素 / Cardio (spec 6.1, 6.2)", () => {
    expect([ja.exercises.category.cardio, ja.exercises.recordMode.cardio]).toEqual(["有酸素", "有酸素"]);
    expect([en.exercises.category.cardio, en.exercises.recordMode.cardio]).toEqual(["Cardio", "Cardio"]);
  });
});
