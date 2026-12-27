import "server-only";

import { notFound } from "next/navigation";
import { cache } from "react";

import { getPageSession, isAdminEmail } from "@/server/auth";

/**
 * The admin screen's gate (spec 4.4, INV-3). Anyone but the admin — signed
 * out, an expired session, any other account — gets `notFound()` before
 * anything of the screen renders, so `/admin` answers exactly like an
 * address no route serves (the root not-found, status 404, the same title):
 * this is why the screen sits outside the `(app)` group, whose layout would
 * send a visitor to /login and draw the app frame around the not-found.
 * `unavailable` (the session could not be checked) is handed on to the
 * `(app)` layout, which shows its connection error with a retry (spec 13).
 * Cached per request: the layout and the metadata share one check.
 */
export const adminPageGate = cache(async (): Promise<"admin" | "unavailable"> => {
  const session = await getPageSession();
  if (session.state === "unavailable") return "unavailable";
  if (session.state === "active" && isAdminEmail(session.email)) return "admin";
  notFound();
});
