export { templateRoutes } from "./routes";
export {
  createTemplateSchema,
  listTemplatesQuerySchema,
  TEMPLATE_EXERCISES_MAX,
  TEMPLATE_NAME_MAX,
  TEMPLATE_NOTE_MAX,
  updateTemplateSchema,
  type CreateTemplate,
  type ListTemplatesQuery,
  type Template,
  type TemplateExercise,
  type UpdateTemplate,
} from "./schema";
export { createTemplate, getTemplate, listTemplates, updateTemplate, type Executor } from "./service";
