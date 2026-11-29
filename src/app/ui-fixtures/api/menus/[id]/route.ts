import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { customMenus } from "@/server/db/schema";
import { defineRoute, idParam, noContent, notFound, ok, updateVersioned, versionField } from "@/server/http";

import { fixtureAuth } from "../../fixture-auth";
import { menuName, menuNote, present } from "../schema";

const owned = (id: string, ownerId: string) => and(eq(customMenus.id, id), eq(customMenus.ownerId, ownerId));

export const PATCH = defineRoute({
  auth: fixtureAuth,
  idempotent: true,
  params: z.object({ id: idParam }),
  // Each field is optional (omitted = kept), so two fields of one menu can be saved separately.
  body: z.object({ version: versionField, name: menuName.optional(), note: menuNote.optional() }),
  handler: async ({ user, params, body, tx }) => {
    const row = await updateVersioned({
      update: () =>
        tx
          .update(customMenus)
          .set({ name: body.name, note: body.note, version: sql`${customMenus.version} + 1`, updatedAt: sql`now()` })
          .where(and(owned(params.id, user.id), eq(customMenus.version, body.version)))
          .returning()
          .then((rows) => rows[0]),
      load: () =>
        tx
          .select()
          .from(customMenus)
          .where(owned(params.id, user.id))
          .then((rows) => rows[0]),
      represent: present,
    });
    return ok(present(row));
  },
});

export const DELETE = defineRoute({
  auth: fixtureAuth,
  idempotent: true,
  params: z.object({ id: idParam }),
  handler: async ({ user, params, tx }) => {
    const rows = await tx.delete(customMenus).where(owned(params.id, user.id)).returning({ id: customMenus.id });
    if (rows.length === 0) throw notFound();
    return noContent();
  },
});
