import "server-only";

import { z } from "zod";

import { clearSessionCookie } from "@/server/auth/cookie";
import { assertSameOrigin } from "@/server/auth/csrf";
import { reauthRequired, signedReauthTokenUserId, verifyReauthToken } from "@/server/auth/reauth";
import { sessionFromRequest } from "@/server/auth/session";
import { defineRoute, ok, unauthenticated } from "@/server/http";

import { accountExists, deleteAccount } from "./service";

const deletionBody = z.object({ reauthToken: z.unknown() }).partial();

const deleted = () => ok({ deleted: true }, { "Set-Cookie": clearSessionCookie() });

/**
 * `POST /api/v1/account/deletion` `{ reauthToken }` (spec 12.3): deletes the
 * account and everything it owns, and ends every session, in one transaction.
 *
 * - Needs the session cookie and a live re-authentication token of that same
 *   session (`POST /api/v1/auth/reauth`): else 401 / 403 `reauth_required`.
 * - Success is 200 `{ deleted: true }` and clears the cookie.
 * - A failure rolls everything back (nothing is deleted); resending succeeds.
 * - The token is the request's idempotency key: a resend after success (the
 *   reply was lost, or a second click) finds the session gone, and is answered
 *   200 again when the token's signature checks out and its user no longer
 *   exists, even after the token has expired (the expiry limits only what the
 *   token may delete; a retry after 5 minutes must not read as "not deleted").
 *   No `Idempotency-Key`: the record would be deleted with the user.
 *
 * Public in `defineRoute` terms because a resend has no session left; the
 * Origin check and the session are done here instead.
 */
export const accountDeletionRoute = defineRoute({
  auth: "public",
  body: deletionBody,
  handler: async ({ request, body, tx }) => {
    assertSameOrigin(request);
    const token = body?.reauthToken;
    const session = await sessionFromRequest(request);

    if (session.state !== "active") {
      const formerUser = signedReauthTokenUserId(token);
      if (formerUser && !(await accountExists(tx, formerUser))) return deleted();
      throw unauthenticated();
    }

    if (!verifyReauthToken(token, { userId: session.userId, sessionId: session.sessionId })) throw reauthRequired();
    // 0 rows: a concurrent send of the same withdrawal committed first; same answer.
    await deleteAccount(tx, session.userId);
    return deleted();
  },
});
