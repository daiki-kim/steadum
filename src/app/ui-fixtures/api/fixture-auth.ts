import "server-only";

import { sessionAuth } from "@/server/auth";
import { notFound, type AuthResolver } from "@/server/http";

/**
 * The resolver of the save-state fixture routes: the real session resolver
 * (Origin check + session cookie, B-004), behind `UI_FIXTURES=1` (the E2E
 * server). Everywhere else every fixture route is the same 404 as an unknown
 * path, before the session is even looked at.
 */
export const fixtureAuth: AuthResolver = async (request) => {
  if (process.env.UI_FIXTURES !== "1") throw notFound();
  return sessionAuth(request);
};
