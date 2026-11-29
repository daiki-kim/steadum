import "server-only";

import { eq } from "drizzle-orm";

import { users } from "@/server/db/schema";
import type { Transaction } from "@/server/http";

/**
 * Deletes the account. Every owned table (`ownedTables` in schema.ts) and
 * `auth_sessions` reference `users` with ON DELETE CASCADE, so this one
 * statement removes all owned data and ends every session of the user, in the
 * caller's transaction: it commits whole or not at all.
 * `false` when there was no such user (already deleted, e.g. by a concurrent
 * request that committed while this one waited on the row lock).
 */
export async function deleteAccount(tx: Transaction, userId: string): Promise<boolean> {
  const rows = await tx.delete(users).where(eq(users.id, userId)).returning({ id: users.id });
  return rows.length > 0;
}

export async function accountExists(tx: Transaction, userId: string): Promise<boolean> {
  const rows = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  return rows.length > 0;
}
