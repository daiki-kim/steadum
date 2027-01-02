import "server-only";

import { adminAuth } from "@/server/admin";
import { created, defineRoute, noContent, notFound, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { createNewsSchema, deleteNewsSchema, idParams, seenSchema, updateNewsSchema } from "./schema";
import { cookieLocale, createNews, deleteNews, getAdminNews, listAdminNews, listNews, markSeen, unreadCount, updateNews } from "./service";

/** The clock every news route reads; tests inject their own. */
export type NewsDeps = { now?: () => Date };

const systemClock = () => new Date();

/**
 * `/api/v1/news/**` (spec 3.3, NEWS-1), for every signed-in user:
 *
 * - `GET /api/v1/news` → `{ seenAt, items: [{ id, title, body, lang, publishedAt }] }`:
 *   the newest 50 published items in the user's language. Never writes, so a
 *   prefetch or a crawler marks nothing read.
 * - `GET /api/v1/news/status` → `{ unread }` (capped at 100). Never writes.
 * - `PUT /api/v1/news/seen { through }` → 204: marks read up to `through`
 *   (clamped to now, never backwards). Idempotent by nature; it also takes an
 *   `Idempotency-Key` like every mutation.
 */
export function newsRoutes(auth: AuthResolver, deps: NewsDeps = {}) {
  const clock = deps.now ?? systemClock;
  return {
    list: {
      GET: defineRoute({
        auth,
        handler: async ({ user, request, tx }) => ok(await listNews(tx, user.id, clock(), cookieLocale(request))),
      }),
    },
    status: {
      GET: defineRoute({
        auth,
        handler: async ({ user, tx }) => ok({ unread: await unreadCount(tx, user.id, clock()) }),
      }),
    },
    seen: {
      PUT: defineRoute({
        auth,
        idempotent: true,
        body: seenSchema,
        handler: async ({ user, body, tx }) => {
          await markSeen(tx, user.id, new Date(body.through), clock());
          return noContent();
        },
      }),
    },
  };
}

const constraints: ConstraintMap = {
  // Checked by zod and the service first; these only translate a value that slipped past them.
  news_title_ja_length: { field: "titleJa", message: "Must be 1 to 80 characters." },
  news_body_ja_length: { field: "bodyJa", message: "Must be 1 to 4000 characters." },
  news_title_en_length: { field: "titleEn", message: "Must be 1 to 80 characters." },
  news_body_en_length: { field: "bodyEn", message: "Must be 1 to 4000 characters." },
  news_items_en_pair: { field: "bodyEn", message: "The English title and body are both given or both left empty." },
};

/**
 * `/api/v1/admin/news/**` (spec 4.4, NEWS-1), behind `adminAuth`: anyone
 * but the admin gets the unknown-address 404 on every route and method.
 *
 * - `GET /admin/news` → `{ items }`: drafts, then scheduled, then published.
 * - `POST /admin/news { titleJa, bodyJa, titleEn?, bodyEn?, publishedAt }` → 201 the item.
 * - `GET /admin/news/[id]` → the item.
 * - `PATCH /admin/news/[id] { version, …changes }` → 200 the item; stale version → 409 with `current`.
 * - `DELETE /admin/news/[id] { version }` → 204; stale version → 409 with `current`.
 *
 * `publishedAt`: `null` (draft), `"now"` (kept as is on an item already published), or an ISO time not earlier than now when changed.
 */
export function newsAdminRoutes(auth: AuthResolver = adminAuth, deps: NewsDeps = {}) {
  const clock = deps.now ?? systemClock;
  return {
    list: {
      GET: defineRoute({
        auth,
        handler: async ({ tx }) => ok({ items: await listAdminNews(tx, clock()) }),
      }),
      POST: defineRoute({
        auth,
        idempotent: true,
        body: createNewsSchema,
        constraints,
        handler: async ({ body, tx }) => created(await createNews(tx, body, clock())),
      }),
    },
    item: {
      GET: defineRoute({
        auth,
        params: idParams,
        handler: async ({ params, tx }) => ok(await getAdminNews(tx, params.id, clock())),
      }),
      PATCH: defineRoute({
        auth,
        idempotent: true,
        params: idParams,
        body: updateNewsSchema,
        constraints,
        handler: async ({ params, body, tx }) => ok(await updateNews(tx, params.id, body, clock())),
      }),
      DELETE: defineRoute({
        auth,
        idempotent: true,
        params: idParams,
        body: deleteNewsSchema,
        handler: async ({ params, body, tx }) => {
          await deleteNews(tx, params.id, body.version, clock());
          return noContent();
        },
      }),
    },
    /** Every method an admin news address does not serve: the same 404 as an unknown address. */
    notFound: defineRoute({
      auth,
      handler: async () => {
        throw notFound();
      },
    }),
  };
}
