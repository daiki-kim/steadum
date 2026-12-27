import { describe, expect, it } from "vitest";

import { catalogs } from "@/i18n/messages";
import { EQUIPMENT, MUSCLE_TAGS } from "@/shared/exercises";

const { ja, en } = catalogs;

import { MUSCLE_TAG_GROUPS } from "./labels";
import { SHOWN_CATEGORIES, SHOWN_RECORD_MODES } from "./model";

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
    // Cardio (WK-3) is not shown until WK-4 adds its labels.
    expect(Object.keys(labels.category).sort()).toEqual([...SHOWN_CATEGORIES].sort());
    expect(Object.keys(labels.equipment).sort()).toEqual([...EQUIPMENT].sort());
    expect(Object.keys(labels.recordMode).sort()).toEqual([...SHOWN_RECORD_MODES].sort());
    expect(Object.keys(labels.muscle).sort()).toEqual([...MUSCLE_TAGS].sort());
  });
});
