import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import { createSession } from "@/server/auth/session";
import type { Database } from "@/server/db/client";
import { allowedAccounts, invites, users } from "@/server/db/schema";

import { getTestDb, uniqueTestEmail } from "../../support/db";

/**
 * A user with a session signed in as `email` (no allowlist row unless
 * `allowlisted`), in the run's shared database unless `db` names another.
 */
export async function userWithSession(email: string, options: { allowlisted?: boolean; db?: Database } = {}) {
  const db = options.db ?? getTestDb();
  const [user] = await db.insert(users).values({ googleSub: `sub-${randomUUID()}` }).returning();
  if (options.allowlisted) await db.insert(allowedAccounts).values({ ownerId: user!.id, email: email.toLowerCase() });
  const session = await db.transaction((tx) => createSession(tx, user!.id, email));
  return { user: user!, email, token: session.token, sessionId: session.sessionId };
}

/** A signed-in account that is on the database allowlist (invited) but is not an admin. */
export const memberSession = () => userWithSession(uniqueTestEmail("member"), { allowlisted: true });

export async function inviteRow(id: string) {
  const [row] = await getTestDb().select().from(invites).where(eq(invites.id, id));
  return row;
}

export async function allowlistRow(userId: string) {
  const [row] = await getTestDb().select().from(allowedAccounts).where(eq(allowedAccounts.ownerId, userId));
  return row;
}
