import { z } from "zod";

import { created, defineRoute, idParam, notFound, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { createMenuSchema, expandMenuSchema, listMenusQuerySchema, updateMenuSchema } from "./schema";
import { createMenu, expandMenu, getMenu, listMenus, updateMenu } from "./service";

const constraints: ConstraintMap = {
  custom_menu_name_not_blank: { field: "name", message: "Must not be blank." },
  custom_menu_item_quantity_positive: { field: "items", message: "Must be greater than 0." },
};

const expandConstraints: ConstraintMap = {
  food_entry_quantity_positive: { field: "items", message: "Must be greater than 0." },
};

const params = z.object({ id: idParam });

/**
 * `/api/v1/custom-menus/**` (spec 7.5). Built from a resolver so tests can
 * pass their own; the route files pass `sessionAuth`.
 *
 * - `GET ?includeArchived=true` → `{ items }`: the owner's menus with totals.
 * - `POST { name, note?, items: [{ foodId, quantity }] }` → 201. Foods must be
 *   common or the owner's own; anything else is the unknown-id 404.
 * - `GET /[id]` → the owner's menu (archived included); else 404.
 * - `PATCH /[id] { version, name?, note?, items?, archived? }` → edit /
 *   archive / restore. A stale `version` is 409.
 * - `POST /[id]/food-entries { localDate, meal, items?: [{ itemId, quantity }] }`
 *   → 201 `{ localDate, meal, entries, firstOfKind }`, one entry per food in one
 *   transaction; `firstOfKind` as for `POST /api/v1/food-entries` (MOTION-3).
 */
export function menuRoutes(auth: AuthResolver) {
  const list = defineRoute({
    auth,
    query: listMenusQuerySchema,
    handler: async ({ user, query, tx }) => ok({ items: await listMenus(tx, user.id, query) }),
  });

  const create = defineRoute({
    auth,
    idempotent: true,
    body: createMenuSchema,
    constraints,
    handler: async ({ user, body, tx }) => created(await createMenu(tx, user.id, body)),
  });

  const get = defineRoute({
    auth,
    params,
    handler: async ({ user, params, tx }) => {
      const menu = await getMenu(tx, user.id, params.id);
      if (!menu) throw notFound();
      return ok(menu);
    },
  });

  const update = defineRoute({
    auth,
    idempotent: true,
    params,
    body: updateMenuSchema,
    constraints,
    handler: async ({ user, params, body, tx }) => ok(await updateMenu(tx, user.id, params.id, body)),
  });

  const expand = defineRoute({
    auth,
    idempotent: true,
    params,
    body: expandMenuSchema,
    constraints: expandConstraints,
    handler: async ({ user, params, body, tx }) => created(await expandMenu(tx, user.id, params.id, body)),
  });

  return { list, create, get, update, expand };
}
