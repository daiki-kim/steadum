import "server-only";

import type { AuthResolver } from "@/server/http";

import { assertSameOrigin } from "./csrf";
import { sessionFromRequest } from "./session";

/**
 * The `AuthResolver` for every signed-in `/api/v1` route: the Origin check
 * (403 `csrf_failed` for anything but GET/HEAD from another origin), then the
 * session cookie (null → 401). The user carries the session's id and address,
 * so handlers do not look the session up again.
 */
export const sessionAuth: AuthResolver = async (request) => {
  assertSameOrigin(request);
  const session = await sessionFromRequest(request);
  return session.state === "active" ? { id: session.userId, session: { id: session.sessionId, email: session.email } } : null;
};
