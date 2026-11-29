import { and, eq, sql } from "drizzle-orm";
import { integer, pgSchema, text, uuid } from "drizzle-orm/pg-core";
import { z } from "zod";

import { users } from "@/server/db/schema";
import {
  created,
  defineRoute,
  idParam,
  notFound,
  ok,
  updateVersioned,
  versionField,
  type AuthResolver,
  type ConstraintMap,
} from "@/server/http";

import { getTestDb, uniqueTestId } from "../../support/db";

/**
 * A test-only resource ("widgets") for exercising the HTTP layer. It lives in
 * its own Postgres schema `http_test` of the per-run test database, so it never
 * touches the production schema (or the `public`-schema structure tests).
 */

const httpTest = pgSchema("http_test");

export const widgets = httpTest.table("widgets", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  name: text("name").notNull(),
  note: text("note"),
  quantity: integer("quantity").notNull(),
  parentId: uuid("parent_id"),
  version: integer("version").notNull().default(1),
});

let ready: Promise<void> | undefined;

/** Creates `http_test.widgets` once per run (files run in parallel, so it is serialized by an advisory lock). */
export function ensureWidgetTable(): Promise<void> {
  ready ??= getTestDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(4242003)`);
    await tx.execute(sql`CREATE SCHEMA IF NOT EXISTS http_test`);
    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS http_test.widgets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
        name text NOT NULL,
        note text,
        quantity integer NOT NULL,
        parent_id uuid REFERENCES http_test.widgets(id) ON DELETE SET NULL,
        version integer NOT NULL DEFAULT 1,
        CONSTRAINT widgets_quantity_positive CHECK (quantity > 0),
        CONSTRAINT widgets_owner_name_unique UNIQUE (owner_id, name)
      )
    `);
  });
  return ready;
}

export async function createOwner(): Promise<string> {
  const [user] = await getTestDb()
    .insert(users)
    .values({ googleSub: uniqueTestId("sub") })
    .returning({ id: users.id });
  if (!user) throw new Error("user insert returned nothing");
  return user.id;
}

/** Test resolver: the owner is whatever `x-test-user` says. B-004 plugs in the real session resolver. */
export const testAuth: AuthResolver = async (request) => {
  const id = request.headers.get("x-test-user");
  return id ? { id } : null;
};

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

export type CallOptions = {
  method?: string;
  owner?: string;
  key?: string;
  /** Sent as JSON unless it is already a string. */
  body?: unknown;
  /** Sent verbatim, with no Content-Type unless `headers` sets one. */
  rawBody?: string;
  params?: Record<string, string>;
  headers?: Record<string, string>;
};

/** Parsed response: a resource representation or the error body (tests read whichever they expect). */
export type ResponseJson = {
  [key: string]: unknown;
  error: { code: string; message: string; fields: Record<string, string>; current?: unknown };
};

export async function call(handler: Handler, path: string, options: CallOptions = {}) {
  const headers = new Headers(options.headers);
  if (options.owner) headers.set("x-test-user", options.owner);
  if (options.key) headers.set("Idempotency-Key", options.key);
  let body: string | undefined;
  if (options.body !== undefined) {
    body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    headers.set("content-type", "application/json");
  }
  if (options.rawBody !== undefined) body = options.rawBody;
  const response = await handler(
    new Request(`http://localhost${path}`, { method: options.method ?? "GET", headers, body }),
    { params: Promise.resolve(options.params ?? {}) },
  );
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    text,
    json: text ? (JSON.parse(text) as ResponseJson) : undefined,
  };
}

export function widgetCount(ownerId: string) {
  return getTestDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(widgets)
    .where(eq(widgets.ownerId, ownerId))
    .then((rows) => rows[0]?.n ?? 0);
}

const present = (row: typeof widgets.$inferSelect) => ({
  id: row.id,
  name: row.name,
  note: row.note,
  quantity: row.quantity,
  parentId: row.parentId,
  version: row.version,
});

const widgetConstraints: ConstraintMap = {
  widgets_owner_name_unique: { field: "name", code: "duplicate_name", message: "A widget with this name already exists." },
  widgets_quantity_positive: { field: "quantity", message: "Must be greater than 0." },
};

// `quantity > 0` is deliberately not in the schema, so the CHECK constraint is what rejects 0.
const createBody = z.object({
  name: z.string().min(1),
  quantity: z.number().int(),
  note: z.string().nullable().optional(),
  parentId: z.uuid().optional(),
});

/** POST /api/v1/widgets */
export const createWidget = defineRoute({
  auth: testAuth,
  idempotent: true,
  body: createBody,
  constraints: widgetConstraints,
  handler: async ({ user, body, tx }) => {
    const [row] = await tx
      .insert(widgets)
      .values({ ownerId: user.id, ...body })
      .returning();
    return created(present(row!));
  },
});

/** GET /api/v1/widgets/[id] */
export const getWidget = defineRoute({
  auth: testAuth,
  params: z.object({ id: idParam }),
  handler: async ({ user, params, tx }) => {
    const [row] = await tx
      .select()
      .from(widgets)
      .where(and(eq(widgets.id, params.id), eq(widgets.ownerId, user.id)));
    if (!row) throw notFound();
    return ok(present(row));
  },
});

/** PATCH /api/v1/widgets/[id] — omitted keys keep their value, explicit null clears. */
export const patchWidget = defineRoute({
  auth: testAuth,
  idempotent: true,
  params: z.object({ id: idParam }),
  body: z.object({
    version: versionField,
    name: z.string().min(1).optional(),
    note: z.string().nullable().optional(),
    quantity: z.number().int().optional(),
  }),
  constraints: widgetConstraints,
  handler: async ({ user, params, body, tx }) => {
    const { version, ...changes } = body;
    const owned = and(eq(widgets.id, params.id), eq(widgets.ownerId, user.id));
    const row = await updateVersioned({
      update: () =>
        tx
          .update(widgets)
          .set({ ...changes, version: sql`${widgets.version} + 1` })
          .where(and(owned, eq(widgets.version, version)))
          .returning()
          .then((rows) => rows[0]),
      load: () => tx.select().from(widgets).where(owned).then((rows) => rows[0]),
      represent: present,
    });
    return ok(present(row));
  },
});

/** POST /api/v1/widgets/[id]/increment — an item route, for idempotency scoping by resource id. */
export const incrementWidget = defineRoute({
  auth: testAuth,
  idempotent: true,
  params: z.object({ id: idParam }),
  body: z.object({ by: z.number().int().positive() }),
  handler: async ({ user, params, body, tx }) => {
    const [row] = await tx
      .update(widgets)
      .set({ quantity: sql`${widgets.quantity} + ${body.by}`, version: sql`${widgets.version} + 1` })
      .where(and(eq(widgets.id, params.id), eq(widgets.ownerId, user.id)))
      .returning();
    if (!row) throw notFound();
    return ok(present(row));
  },
});
