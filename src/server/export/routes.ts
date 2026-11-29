import { defineRoute, ok, type AuthResolver } from "@/server/http";

import { buildExport, contentDisposition, exportFileName } from "./service";

/**
 * `GET /api/v1/account/export` (spec 12.2): the signed-in user's data as one
 * JSON download. Read-only, so it is a GET without `Idempotency-Key`. All
 * tables are read in one repeatable-read snapshot, so a save landing during
 * the export cannot leave, say, a set without its session.
 */
export function exportRoutes(auth: AuthResolver) {
  const GET = defineRoute({
    auth,
    isolation: "repeatable read",
    handler: async ({ user, tx }) => {
      const { localDate, document } = await buildExport(tx, user.id, new Date(), user.session?.id ?? null);
      return ok(document, {
        "Content-Disposition": contentDisposition(exportFileName(localDate)),
        "Content-Type": "application/json; charset=utf-8",
      });
    },
  });
  return { GET };
}
