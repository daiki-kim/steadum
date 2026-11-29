/**
 * Workout templates (spec 6.3, B-011U). Screens for `/workouts/templates/**`:
 * the list, creating one, and editing one (name and note save as typed, the
 * exercise list on every add / remove / move, archive and restore).
 *
 * - `TEMPLATES_KEY` — every template query; B-014's start-from-a-template list sits under it too.
 * - `TEMPLATES_HREF` — the management screens' URL, linked from the `/workouts` day screen.
 * - `TEMPLATES_API` / `templatePath` — the API paths (B-011), for the session screens' start-from-a-template list.
 */
export { templatePath, TEMPLATES_API, type Template, type TemplateExercise } from "./model";
export { TEMPLATES_KEY, useTemplate, useTemplateList } from "./queries";
export { NEW_TEMPLATE_HREF, templateHref, TEMPLATES_HREF } from "./routes";
export { NewTemplateScreen, TemplateDetailScreen, TemplateListScreen } from "./screens";
