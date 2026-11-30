import { describe, expect, it } from "vitest";

import { TEMPLATE_EXERCISES_MAX as SERVER_EXERCISES_MAX, TEMPLATE_NAME_MAX as SERVER_NAME_MAX, TEMPLATE_NOTE_MAX as SERVER_NOTE_MAX } from "@/server/templates/schema";
import type { Exercise } from "@/shared/exercises";

import {
  addExercise,
  draftFromTemplate,
  exerciseFromCatalog,
  exercisesChanged,
  moveExercise,
  removeExercise,
  sameExercises,
  TEMPLATE_EXERCISES_MAX,
  TEMPLATE_NAME_MAX,
  TEMPLATE_NOTE_MAX,
  templatePath,
  toCreateBody,
  toUpdateBody,
  validateDraft,
  type Template,
  type TemplateExercise,
} from "./model";

const ex = (id: string, archived = false): TemplateExercise => ({
  exerciseId: id,
  name: id,
  category: "chest",
  equipment: "barbell",
  recordMode: "weighted",
  sideMultiplier: 1,
  common: true,
  archived,
});

describe("limits", () => {
  it("are the API's (src/server/templates/schema.ts)", () => {
    expect(TEMPLATE_NAME_MAX).toBe(SERVER_NAME_MAX);
    expect(TEMPLATE_NOTE_MAX).toBe(SERVER_NOTE_MAX);
    expect(TEMPLATE_EXERCISES_MAX).toBe(SERVER_EXERCISES_MAX);
  });
});

describe("exercise list", () => {
  it("adds at the end, and a second add of the same exercise changes nothing (the API refuses repeats)", () => {
    const list = addExercise([ex("a")], ex("b"));
    expect(list.map((e) => e.exerciseId)).toEqual(["a", "b"]);
    expect(addExercise(list, ex("a")).map((e) => e.exerciseId)).toEqual(["a", "b"]);
  });

  it("removes by exercise id", () => {
    expect(removeExercise([ex("a"), ex("b"), ex("c")], "b").map((e) => e.exerciseId)).toEqual(["a", "c"]);
  });

  it("moves one place up or down, and not past either end", () => {
    const list = [ex("a"), ex("b"), ex("c")];
    expect(moveExercise(list, 2, -1)!.map((e) => e.exerciseId)).toEqual(["a", "c", "b"]);
    expect(moveExercise(list, 0, 1)!.map((e) => e.exerciseId)).toEqual(["b", "a", "c"]);
    expect(moveExercise(list, 0, -1)).toBeNull();
    expect(moveExercise(list, 2, 1)).toBeNull();
  });

  it("compares lists by ids and order only (a re-read catalog row with other fields is the same list)", () => {
    expect(sameExercises([ex("a"), ex("b")], [{ ...ex("a"), name: "別名" }, ex("b", true)])).toBe(true);
    expect(sameExercises([ex("a"), ex("b")], [ex("b"), ex("a")])).toBe(false);
    expect(sameExercises([ex("a")], [ex("a"), ex("b")])).toBe(false);
  });

  it("takes a catalog exercise as it shows in a template", () => {
    const catalog: Exercise = {
      id: "x",
      name: "ベンチプレス",
      category: "chest",
      muscleTags: ["chest"],
      equipment: "barbell",
      recordMode: "weighted",
      sideMultiplier: 1,
      common: true,
      archived: false,
      inUse: false,
      version: 4,
    };
    expect(exerciseFromCatalog(catalog)).toEqual({
      exerciseId: "x",
      name: "ベンチプレス",
      category: "chest",
      equipment: "barbell",
      recordMode: "weighted",
      sideMultiplier: 1,
      common: true,
      archived: false,
    });
  });
});

describe("validateDraft", () => {
  const draft = { name: "Push", note: "", exercises: [ex("a")] };

  it("accepts a name with a note and no exercises (they can be added later)", () => {
    expect(validateDraft({ ...draft, exercises: [] })).toEqual({});
  });

  it("refuses a blank name, and a name over the limit after trimming", () => {
    expect(validateDraft({ ...draft, name: "   " })).toEqual({ name: "required" });
    expect(validateDraft({ ...draft, name: ` ${"a".repeat(TEMPLATE_NAME_MAX)} ` })).toEqual({});
    expect(validateDraft({ ...draft, name: "a".repeat(TEMPLATE_NAME_MAX + 1) })).toEqual({ name: "tooLong" });
  });

  it("refuses a note over the limit, at exactly the limit it passes", () => {
    expect(validateDraft({ ...draft, note: "a".repeat(TEMPLATE_NOTE_MAX) })).toEqual({});
    expect(validateDraft({ ...draft, note: "a".repeat(TEMPLATE_NOTE_MAX + 1) })).toEqual({ note: "tooLong" });
  });

  it("refuses more exercises than the limit, at exactly the limit it passes", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ex(`e${i}`));
    expect(validateDraft({ ...draft, exercises: many(TEMPLATE_EXERCISES_MAX) })).toEqual({});
    expect(validateDraft({ ...draft, exercises: many(TEMPLATE_EXERCISES_MAX + 1) })).toEqual({ exercises: "tooMany" });
  });
});

describe("request bodies", () => {
  it("creates with the trimmed name, the note as typed, and the exercise ids in order", () => {
    expect(toCreateBody({ name: "  Push  ", note: " 胸の日 ", exercises: [ex("b"), ex("a")] })).toEqual({ name: "Push", note: " 胸の日 ", exerciseIds: ["b", "a"] });
  });

  it("addresses one template by its encoded id", () => {
    expect(templatePath("a/b")).toBe("/api/v1/workout-templates/a%2Fb");
  });
});

describe("editing a saved template (explicit save, UI-6)", () => {
  const template: Template = { id: "t1", name: "Push", note: "胸", exercises: [ex("a"), ex("b")], archived: false, version: 4 };

  it("starts the draft from the template as saved", () => {
    expect(draftFromTemplate(template)).toEqual({ name: "Push", note: "胸", exercises: [ex("a"), ex("b")] });
  });

  it("tells a changed exercise list (added, removed, moved) from the same one", () => {
    expect(exercisesChanged(draftFromTemplate(template), template)).toBe(false);
    expect(exercisesChanged({ ...draftFromTemplate(template), exercises: [ex("b"), ex("a")] }, template)).toBe(true);
    expect(exercisesChanged({ ...draftFromTemplate(template), exercises: [ex("a")] }, template)).toBe(true);
    expect(exercisesChanged({ ...draftFromTemplate(template), exercises: [ex("a"), ex("b"), ex("c")] }, template)).toBe(true);
  });

  it("sends the name and note on the template's version, and the exercise ids only when the list changed", () => {
    expect(toUpdateBody({ name: " Push A ", note: "", exercises: [ex("a"), ex("b")] }, template)).toEqual({ version: 4, name: "Push A", note: "" });
    expect(toUpdateBody({ name: "Push", note: "胸", exercises: [ex("b"), ex("a")] }, template)).toEqual({ version: 4, name: "Push", note: "胸", exerciseIds: ["b", "a"] });
    expect(toUpdateBody({ name: "Push", note: "胸", exercises: [] }, template)).toEqual({ version: 4, name: "Push", note: "胸", exerciseIds: [] });
  });
});
