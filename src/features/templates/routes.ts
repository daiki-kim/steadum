/**
 * URLs of the workout template screens, under the Workouts area (DESIGN.md:
 * the five areas own their URLs; the navigation stays on Workouts). A plain
 * module, so server components can import the strings.
 */
export const TEMPLATES_HREF = "/workouts/templates";
export const NEW_TEMPLATE_HREF = `${TEMPLATES_HREF}/new`;
export const templateHref = (id: string) => `${TEMPLATES_HREF}/${encodeURIComponent(id)}`;
