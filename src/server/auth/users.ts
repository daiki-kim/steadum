import "server-only";

import { eq } from "drizzle-orm";

import { profiles, users } from "@/server/db/schema";
import type { Transaction } from "@/server/http";

/**
 * The user for a verified Google identity, found by `sub` only (Google's
 * stable account id; an email address can later belong to another account).
 * Otherwise a new user and a default profile are created. Nothing else about
 * the account is stored on the user: the email lives on the session (SEC-7).
 */
export async function findOrCreateUser(tx: Transaction, identity: { sub: string }): Promise<{ id: string }> {
  const [bySub] = await tx.select({ id: users.id }).from(users).where(eq(users.googleSub, identity.sub));
  let id = bySub?.id;

  if (!id) {
    // A concurrent first sign-in with the same sub inserts nothing here and is found below.
    const [created] = await tx
      .insert(users)
      .values({ googleSub: identity.sub })
      .onConflictDoNothing({ target: users.googleSub })
      .returning({ id: users.id });
    id = created?.id ?? (await tx.select({ id: users.id }).from(users).where(eq(users.googleSub, identity.sub)))[0]!.id;
  }

  await tx.insert(profiles).values({ ownerId: id }).onConflictDoNothing({ target: profiles.ownerId });
  return { id };
}
