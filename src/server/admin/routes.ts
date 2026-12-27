import "server-only";

import { z } from "zod";

import { created, defineRoute, idParam, notFound, ok, versionField, type AuthResolver, type NextRouteHandler } from "@/server/http";

import { adminAuth } from "./auth";
import { createInvite, listAllowedAccounts, listInvites, revokeInvite } from "./invites";

/**
 * Every /api/v1 address no route serves (`src/app/api/v1/[...rest]`): the
 * `notFound()` response a `defineRoute` route sends, byte for byte and with
 * the same headers, so an admin address answered to a non-admin cannot be
 * told apart from one that does not exist (spec 4.4). Needs no session and
 * no database, so it answers the same while the database is down.
 */
export const unknownApiRoute: NextRouteHandler = async () =>
  new Response(JSON.stringify(notFound().toBody()), { status: 404, headers: { "Cache-Control": "no-store", "content-type": "application/json" } });

/** RFC 5321 caps an address at 254 characters. */
const EMAIL_MAX = 254;

/** An address to bind the invite to: trimmed and lower-cased; omitted, null or "" binds none. */
const inviteEmail = z
  .union([
    z.null(),
    z
      .string()
      .trim()
      .max(EMAIL_MAX)
      .transform((value) => (value === "" ? null : value.toLowerCase()))
      .pipe(z.union([z.null(), z.email()])),
  ])
  .optional()
  .transform((value) => value ?? null);

/**
 * The admin API (spec 4.4, INV-2), every route behind `adminAuth`:
 *
 * - `GET /api/v1/admin/invites` → `{ invites }`, newest first.
 * - `POST /api/v1/admin/invites { email? }` → 201 `{ invite, path }`; `path` is the
 *   invite link (the only time its token is told). Not idempotent on purpose:
 *   an idempotency record would store the response, token included; a retried
 *   create only leaves an extra unused invite that expires.
 * - `DELETE /api/v1/admin/invites/[id] { version }` → 200 the revoked invite.
 * - `GET /api/v1/admin/allowlist` → `{ accounts: [{ email, createdAt }] }`, newest first.
 * - `notFound`: every other admin address and method, the same 404.
 */
export function adminRoutes(auth: AuthResolver = adminAuth) {
  const listInvitesRoute = defineRoute({
    auth,
    handler: async ({ tx }) => ok({ invites: await listInvites(tx) }),
  });

  const createInviteRoute = defineRoute({
    auth,
    body: z.object({ email: inviteEmail }),
    handler: async ({ body, tx }) => created(await createInvite(tx, body.email)),
  });

  const revokeInviteRoute = defineRoute({
    auth,
    idempotent: true,
    params: z.object({ id: idParam }),
    body: z.object({ version: versionField }),
    handler: async ({ params, body, tx }) => ok(await revokeInvite(tx, params.id, body.version)),
  });

  const allowlistRoute = defineRoute({
    auth,
    handler: async ({ tx }) => ok({ accounts: await listAllowedAccounts(tx) }),
  });

  const notFoundRoute = defineRoute({
    auth,
    handler: async () => {
      throw notFound();
    },
  });

  return { listInvites: listInvitesRoute, createInvite: createInviteRoute, revokeInvite: revokeInviteRoute, allowlist: allowlistRoute, notFound: notFoundRoute };
}
