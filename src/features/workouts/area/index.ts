/**
 * Parts shared by every screen of the Workouts area (UX-1):
 *
 * - `WorkoutAreaNav` — Log, History, Exercises, Templates, mounted once by `src/app/(app)/workouts/layout.tsx`.
 * - `useNameSummary` / `summarizeNames` — a list of exercise names as "A · B · C and n more".
 */
export { WorkoutAreaNav, workoutSectionOf } from "./area-nav";
export { summarizeNames, SUMMARY_NAMES, useNameSummary, useTemplateExercisesSummary } from "./name-summary";
