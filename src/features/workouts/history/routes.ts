/**
 * URLs of the workout history (B-015). A plain module, so server components
 * can import the strings.
 */
export const HISTORY_HREF = "/workouts/history";

/**
 * The workout record of one local date (DESIGN.md Navigation and URLs): the
 * screen that lists, corrects and deletes that day's sessions (B-014).
 */
export const workoutDayHref = (date: string) => `/workouts/${date}`;
