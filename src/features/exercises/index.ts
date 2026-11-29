/**
 * Exercise catalog (spec 6.1, B-010U). Screens for `/workouts/exercises/**`
 * and the parts other workout screens reuse:
 *
 * - `ExercisePicker` — search and choose a live exercise (sessions, templates).
 * - `ExerciseBrowser` — the same list with caller-owned filters and row action.
 * - `useExerciseCatalog` / `useExercise` — the cached reads; invalidate `EXERCISES_KEY` after changes.
 */
export { ExerciseBadges, ExerciseBrowser, ExercisePicker, type ExerciseBrowserProps, type ExercisePickerProps, type ExerciseRowAction } from "./exercise-browser";
export { ExerciseForm, type ExerciseFormProps } from "./exercise-form";
export { filterExercises, filtersFromSearchParams, NO_FILTERS, type Exercise, type ExerciseFilters } from "./model";
export { EXERCISES_KEY, useExercise, useExerciseCatalog } from "./queries";
export { CATALOG_HREF, exerciseHref, exerciseProgressHref, NEW_EXERCISE_HREF } from "./routes";
export { ExerciseCatalogScreen, ExerciseDetailScreen, NewExerciseScreen } from "./screens";
