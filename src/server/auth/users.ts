import "server-only";

import { eq } from "drizzle-orm";

import { profiles, users } from "@/server/db/schema";
import type { Transaction } from "@/server/http";
import { startOnboarding } from "@/server/onboarding/service";

/**
 * The user for a verified Google identity, found by `sub` only (Google's
 * stable account id; an email address can later belong to another account).
 * Otherwise a new user, a default profile and the first-run onboarding
 * state are created. Nothing else about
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
    // The first sign-up shows the intro and the area hints (spec 4.5); a later sign-in leaves them as they are.
    if (created) await startOnboarding(tx, id);
  }

  await tx.insert(profiles).values({ ownerId: id }).onConflictDoNothing({ target: profiles.ownerId });
  return { id };
}
