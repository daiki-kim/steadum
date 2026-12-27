import "server-only";

import { isAdminEmail, sessionAuth } from "@/server/auth";
import { notFound, type AuthResolver } from "@/server/http";

/**
 * The resolver of every admin route (spec 4.4): a live session signed in
 * with one of the environment's addresses. Anyone else (no session, an
 * expired one, any other account) gets the plain 404 an unknown address
 * gets, before params, body or Idempotency-Key are looked at, so nothing
 * tells them the admin API exists. The Origin check comes first, as on
 * every signed-in route (the proxy answers it the same for every path).
 */
export const adminAuth: AuthResolver = async (request) => {
  const user = await sessionAuth(request);
  if (!user?.session || !isAdminEmail(user.session.email)) throw notFound();
  return user;
};
