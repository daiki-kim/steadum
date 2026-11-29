import { z } from "zod";

import { created, defineRoute, idParam, notFound, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { createTemplateSchema, listTemplatesQuerySchema, updateTemplateSchema } from "./schema";
import { createTemplate, getTemplate, listTemplates, updateTemplate } from "./service";

const constraints: ConstraintMap = {
  workout_template_name_not_blank: { field: "name", message: "Must not be blank." },
};

const params = z.object({ id: idParam });

/**
 * `/api/v1/workout-templates` and `/api/v1/workout-templates/[id]` (spec 6.3).
 * Built from a resolver so tests can pass their own; the route files pass `sessionAuth`.
 *
 * - `GET ?includeArchived=true` → `{ items }`: the owner's templates.
 * - `POST` → 201 `{ name, note?, exerciseIds? }`. Exercises must be common or
 *   the owner's own; anything else is the unknown-id 404.
 * - `GET /[id]` → the owner's template (archived included); else 404.
 * - `PATCH /[id]` → edit / reorder (`exerciseIds` replaces the list) /
 *   archive / restore. A stale `version` is 409.
 */
export function templateRoutes(auth: AuthResolver) {
  const list = defineRoute({
    auth,
    query: listTemplatesQuerySchema,
    handler: async ({ user, query, tx }) => ok({ items: await listTemplates(tx, user.id, query) }),
  });

  const create = defineRoute({
    auth,
    idempotent: true,
    body: createTemplateSchema,
    constraints,
    handler: async ({ user, body, tx }) => created(await createTemplate(tx, user.id, body)),
  });

  const get = defineRoute({
    auth,
    params,
    handler: async ({ user, params, tx }) => {
      const template = await getTemplate(tx, user.id, params.id);
      if (!template) throw notFound();
      return ok(template);
    },
  });

  const update = defineRoute({
    auth,
    idempotent: true,
    params,
    body: updateTemplateSchema,
    constraints,
    handler: async ({ user, params, body, tx }) => ok(await updateTemplate(tx, user.id, params.id, body)),
  });

  return { list, create, get, update };
}
