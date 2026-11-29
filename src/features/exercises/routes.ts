/**
 * URLs of the catalog screens, under the Workouts area (DESIGN.md: the five
 * areas own their URLs; the navigation stays on Workouts). A plain module, so
 * server components can import the strings.
 */
export const CATALOG_HREF = "/workouts/exercises";
export const NEW_EXERCISE_HREF = `${CATALOG_HREF}/new`;
export const exerciseHref = (id: string) => `${CATALOG_HREF}/${encodeURIComponent(id)}`;
/** Per-exercise progress (B-015), under the exercise's own URL. */
export const exerciseProgressHref = (id: string) => `${exerciseHref(id)}/progress`;
