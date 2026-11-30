/**
 * Pure logic of the workout template screens (spec 6.3): the template's
 * shape as the API returns it, the create draft, its validation and request
 * body, and the ordered exercise list (add / remove / move). No React here,
 * so it is unit-tested directly (model.test.ts).
 */
import type { Equipment, Exercise, ExerciseCategory, RecordMode, SideMultiplier } from "@/shared/exercises";

export const TEMPLATES_API = "/api/v1/workout-templates";
export const templatePath = (id: string) => `${TEMPLATES_API}/${encodeURIComponent(id)}`;

/** The API's limits (src/server/templates/schema.ts; model.test.ts keeps them equal). */
export const TEMPLATE_NAME_MAX = 100;
export const TEMPLATE_NOTE_MAX = 1000;
export const TEMPLATE_EXERCISES_MAX = 50;

/** An exercise of a template, as the catalog currently describes it. */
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

export type TemplateDraft = { name: string; note: string; exercises: TemplateExercise[] };

export const EMPTY_DRAFT: TemplateDraft = { name: "", note: "", exercises: [] };

/** A catalog exercise picked in the screen, shown in the list before the server has it. */
export function exerciseFromCatalog(exercise: Exercise): TemplateExercise {
  const { id, name, category, equipment, recordMode, sideMultiplier, common, archived } = exercise;
  return { exerciseId: id, name, category, equipment, recordMode, sideMultiplier, common, archived };
}

/** Adds at the end; an exercise already in the list stays where it is (the API refuses repeats). */
export function addExercise(list: readonly TemplateExercise[], exercise: TemplateExercise): TemplateExercise[] {
  return list.some((other) => other.exerciseId === exercise.exerciseId) ? [...list] : [...list, exercise];
}

export function removeExercise(list: readonly TemplateExercise[], exerciseId: string): TemplateExercise[] {
  return list.filter((exercise) => exercise.exerciseId !== exerciseId);
}

/** `list` with the one at `index` moved by `delta`, or `null` when it cannot move. */
export function moveExercise<T>(list: readonly T[], index: number, delta: -1 | 1): T[] | null {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return null;
  const next = [...list];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export const exerciseIdsOf = (list: readonly TemplateExercise[]) => list.map((exercise) => exercise.exerciseId);

/** The same exercises in the same order: what `exerciseIds` would send. */
export function sameExercises(a: readonly TemplateExercise[], b: readonly TemplateExercise[]): boolean {
  return a.length === b.length && a.every((exercise, index) => exercise.exerciseId === b[index]!.exerciseId);
}

export type NameError = "required" | "tooLong";

export function nameError(name: string): NameError | null {
  const trimmed = name.trim();
  if (trimmed === "") return "required";
  if (trimmed.length > TEMPLATE_NAME_MAX) return "tooLong";
  return null;
}

export const noteTooLong = (note: string) => note.length > TEMPLATE_NOTE_MAX;

export type DraftErrors = { name?: NameError; note?: "tooLong"; exercises?: "tooMany" };

export function validateDraft(draft: TemplateDraft): DraftErrors {
  const errors: DraftErrors = {};
  const name = nameError(draft.name);
  if (name) errors.name = name;
  if (noteTooLong(draft.note)) errors.note = "tooLong";
  if (draft.exercises.length > TEMPLATE_EXERCISES_MAX) errors.exercises = "tooMany";
  return errors;
}

export function toCreateBody(draft: TemplateDraft) {
  return { name: draft.name.trim(), note: draft.note, exerciseIds: exerciseIdsOf(draft.exercises) };
}

/** The edit draft of a saved template (UI-6: edited on the page, sent by an explicit save). */
export function draftFromTemplate(template: Pick<Template, "name" | "note" | "exercises">): TemplateDraft {
  return { name: template.name, note: template.note, exercises: [...template.exercises] };
}

/** Whether the draft's exercises differ from the template's (ids and order). */
export const exercisesChanged = (draft: TemplateDraft, template: Pick<Template, "exercises">) => !sameExercises(draft.exercises, template.exercises);

/**
 * Name and note on top of the version on screen, plus the whole exercise
 * list only when it changed: "keep mine" over another tab's change of the
 * exercises then overwrites the name and note alone (as menus do, B-023).
 */
export function toUpdateBody(draft: TemplateDraft, template: Pick<Template, "version" | "exercises">) {
  const { exerciseIds, ...rest } = toCreateBody(draft);
  return exercisesChanged(draft, template) ? { version: template.version, ...rest, exerciseIds } : { version: template.version, ...rest };
}
