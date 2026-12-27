/**
 * Pure logic of the exercise catalog screens (spec 6.1): client-side filtering, the filters' URL form, and the create/edit form's
 * draft, validation and request bodies. No React here, so it is unit-tested
 * directly (model.test.ts).
 */
import {
  EQUIPMENT,
  EXERCISE_CATEGORIES,
  EXERCISE_NAME_MAX,
  type Equipment,
  type Exercise,
  type ExerciseCategory,
  type MuscleTag,
  type RecordMode,
  type SideMultiplier,
} from "@/shared/exercises";

export type { Exercise };

export type ExerciseFilters = {
  /** Free text matched against the name (presets are English only, UX-2). */
  query: string;
  category: ExerciseCategory | null;
  equipment: Equipment | null;
  /** Also list archived exercises. */
  archived: boolean;
};

export const NO_FILTERS: ExerciseFilters = { query: "", category: null, equipment: null, archived: false };

export function hasFilters(filters: ExerciseFilters): boolean {
  return filters.query.trim() !== "" || filters.category !== null || filters.equipment !== null;
}

/**
 * Case-, width-, space- and hyphen-insensitive form for matching: full-width
 * "MY" matches "my", "pullup" and "pull up" match "Pull-Up".
 */
function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{Pd}]+/gu, "");
}

/**
 * The exercises matching `filters`, in the order given (the API's: category,
 * then name). The whole catalog is small (tens of rows), so it is fetched once
 * and narrowed in the browser as the user types.
 */
export function filterExercises(exercises: readonly Exercise[], filters: ExerciseFilters): Exercise[] {
  const query = normalize(filters.query);
  return exercises.filter(
    (exercise) =>
      (filters.archived || !exercise.archived) &&
      (filters.category === null || exercise.category === filters.category) &&
      (filters.equipment === null || exercise.equipment === filters.equipment) &&
      (query === "" || normalize(exercise.name).includes(query)),
  );
}

/**
 * Whether `query` has a letter outside the Latin script (Japanese, say).
 * Presets have English names only (UX-2), so such a query can match only the
 * owner's own exercises; with no match the screen says so instead of
 * suggesting a new exercise that would duplicate a preset.
 */
export function hasNonLatinLetters(query: string): boolean {
  return /(?!\p{Script=Latin})\p{L}/u.test(query.normalize("NFKC"));
}

const isCategory = (value: string | null): value is ExerciseCategory => value !== null && (EXERCISE_CATEGORIES as readonly string[]).includes(value);
const isEquipment = (value: string | null): value is Equipment => value !== null && (EQUIPMENT as readonly string[]).includes(value);

/** Filters from the catalog URL (`?q=&category=&equipment=&archived=1`); unknown values are ignored. */
export function filtersFromSearchParams(params: Pick<URLSearchParams, "get">): ExerciseFilters {
  const category = params.get("category");
  const equipment = params.get("equipment");
  return {
    query: params.get("q") ?? "",
    category: isCategory(category) ? category : null,
    equipment: isEquipment(equipment) ? equipment : null,
    archived: params.get("archived") === "1",
  };
}

export function filtersToSearchParams(filters: ExerciseFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.query !== "") params.set("q", filters.query);
  if (filters.category) params.set("category", filters.category);
  if (filters.equipment) params.set("equipment", filters.equipment);
  if (filters.archived) params.set("archived", "1");
  return params;
}

/**
 * What the create/edit form holds. Selects start empty (`""`) so the user
 * picks a category and equipment on purpose; the side multiplier is a string
 * because it comes from a radio group.
 */
export type ExerciseDraft = {
  name: string;
  category: ExerciseCategory | "";
  equipment: Equipment | "";
  muscleTags: MuscleTag[];
  recordMode: RecordMode;
  sideMultiplier: "1" | "2";
};

export const EMPTY_DRAFT: ExerciseDraft = { name: "", category: "", equipment: "", muscleTags: [], recordMode: "weighted", sideMultiplier: "1" };

export function draftFromExercise(exercise: Exercise): ExerciseDraft {
  return {
    name: exercise.name,
    category: exercise.category,
    equipment: exercise.equipment,
    muscleTags: [...exercise.muscleTags] as MuscleTag[],
    recordMode: exercise.recordMode,
    sideMultiplier: String(exercise.sideMultiplier) as "1" | "2",
  };
}

/**
 * The draft with another record format. Cardio has no sides (WK-3), so it
 * sets the side multiplier back to 1; the form hides that input for cardio.
 */
export function withRecordMode(draft: ExerciseDraft, recordMode: RecordMode): ExerciseDraft {
  return recordMode === "cardio" ? { ...draft, recordMode, sideMultiplier: "1" } : { ...draft, recordMode };
}

/**
 * The draft with another category. Choosing 有酸素 also picks the cardio
 * record format (the user can still change it) unless the exercise is in use,
 * whose record format is fixed (spec 6.1).
 */
export function withCategory(draft: ExerciseDraft, category: ExerciseCategory | "", locked: boolean): ExerciseDraft {
  const next = { ...draft, category };
  return category === "cardio" && !locked ? withRecordMode(next, "cardio") : next;
}

/** Message keys (`exercises.form.errors.*`) by form field. */
export type DraftErrors = Partial<Record<"name" | "category" | "equipment", "nameRequired" | "nameTooLong" | "categoryRequired" | "equipmentRequired">>;

/** The same rules as the API (src/server/exercises/schema.ts), checked before sending. */
export function validateDraft(draft: ExerciseDraft): DraftErrors {
  const errors: DraftErrors = {};
  const name = draft.name.trim();
  if (name === "") errors.name = "nameRequired";
  else if (name.length > EXERCISE_NAME_MAX) errors.name = "nameTooLong";
  if (draft.category === "") errors.category = "categoryRequired";
  if (draft.equipment === "") errors.equipment = "equipmentRequired";
  return errors;
}

export type ExerciseBody = {
  name: string;
  category: ExerciseCategory;
  equipment: Equipment;
  muscleTags: MuscleTag[];
  recordMode: RecordMode;
  sideMultiplier: SideMultiplier;
};

/** `POST /api/v1/exercises`. Call after `validateDraft` found nothing. */
export function toCreateBody(draft: ExerciseDraft): ExerciseBody {
  return {
    name: draft.name.trim(),
    category: draft.category as ExerciseCategory,
    equipment: draft.equipment as Equipment,
    muscleTags: draft.muscleTags,
    recordMode: draft.recordMode,
    // Cardio has one side whatever the draft says (the API refuses 2, WK-3).
    sideMultiplier: draft.recordMode === "cardio" ? 1 : (Number(draft.sideMultiplier) as SideMultiplier),
  };
}

/**
 * `PATCH /api/v1/exercises/[id]` with the whole form and the version it is
 * based on. For an exercise in use, the record mode and side multiplier are
 * the stored ones whatever the draft says: they cannot change (spec 6.1), and
 * the inputs are disabled, so a stale draft (the exercise became used after
 * the form was opened) must not keep the save failing.
 */
export function toUpdateBody(draft: ExerciseDraft, exercise: Exercise): ExerciseBody & { version: number } {
  const body = toCreateBody(draft);
  if (exercise.inUse) {
    body.recordMode = exercise.recordMode;
    body.sideMultiplier = exercise.sideMultiplier;
  }
  return { ...body, version: exercise.version };
}
