/**
 * URLs of the workout screens (DESIGN.md Navigation and URLs). A plain
 * module, so server components can import the strings.
 */
export const WORKOUTS_HREF = "/workouts";
/** One day's sessions; the date is the user's local date (YYYY-MM-DD). */
export const workoutDayHref = (date: string) => `${WORKOUTS_HREF}/${date}`;
/** One session: in progress, or completed (view, correct, delete). */
export const sessionHref = (id: string) => `${WORKOUTS_HREF}/sessions/${encodeURIComponent(id)}`;
