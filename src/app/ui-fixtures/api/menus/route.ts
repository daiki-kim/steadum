import { asc, eq } from "drizzle-orm";
import { z } from "zod";

import { customMenus } from "@/server/db/schema";
import { created, defineRoute, ok } from "@/server/http";

import { fixtureAuth } from "../fixture-auth";
import { menuName, present } from "./schema";

/**
 * Save-state fixture API (E2E only, see ../fixture-auth.ts): the records the
 * `/save-fixture` screen creates, edits and deletes through the real HTTP
 * layer, idempotency and database.
 */
export const GET = defineRoute({
  auth: fixtureAuth,
  handler: async ({ user, tx }) => {
    const rows = await tx.select().from(customMenus).where(eq(customMenus.ownerId, user.id)).orderBy(asc(customMenus.createdAt), asc(customMenus.id));
    return ok({ menus: rows.map(present) });
  },
});

export const POST = defineRoute({
  auth: fixtureAuth,
  idempotent: true,
  body: z.object({ name: menuName }),
  handler: async ({ user, body, tx }) => {
    const [row] = await tx.insert(customMenus).values({ ownerId: user.id, name: body.name }).returning();
    return created(present(row!));
  },
});
