import "server-only";

import { and, eq, gt, isNull, or, sql } from "drizzle-orm";

import { allowedAccounts, invites } from "@/server/db/schema";
import type { Transaction } from "@/server/http";

import { adminEmail, isAllowedEmail } from "./config";
import { hashInviteToken, isInviteTokenShape } from "./invite-token";

/**
 * Who may sign in (spec 2.3, 4.4, INV-2): the one admin
 * (`STEADUM_ADMIN_EMAIL`), the addresses in `STEADUM_ALLOWED_EMAILS` (the
 * allowlist's initial registration, no admin rights) and the accounts on the
 * database allowlist, which an invite puts there.
 */

const normalize = (email: string) => email.trim().toLowerCase();

/**
 * An invite that was never used keeps the address the admin typed into it
 * only this many days after it ended (expired, or revoked if earlier): the
 * privacy policy says so (INV-4, tests/unit/legal/policy-numbers.test.ts).
 * A used invite stays with the account it registered and goes with it.
 */
export const ENDED_INVITE_RETENTION_DAYS = 30;

/** Ended invites deleted per call (bounded, like the expired-session sweep). */
const INVITE_PURGE_BATCH = 100;

/**
 * Housekeeping run when an invite is created and on every successful sign-in
 * (createSession, beside the expired-session sweep; a refused sign-in rolls
 * its transaction back, so it purges nothing): deletes up to a
 * batch of unused invites that ended at least ENDED_INVITE_RETENTION_DAYS
 * ago, oldest first. Rows another call is deleting are skipped, so concurrent
 * calls never wait on each other.
 */
export async function purgeEndedInvites(tx: Transaction): Promise<void> {
  await tx.execute(sql`
    DELETE FROM ${invites}
    WHERE id IN (
      SELECT id FROM ${invites}
      WHERE used_at IS NULL
        AND LEAST(COALESCE(revoked_at, expires_at), expires_at) <= now() - make_interval(days => ${ENDED_INVITE_RETENTION_DAYS})
      ORDER BY LEAST(COALESCE(revoked_at, expires_at), expires_at)
      LIMIT ${INVITE_PURGE_BATCH}
      FOR UPDATE SKIP LOCKED
    )
  `);
}

/** The admin is exactly the `STEADUM_ADMIN_EMAIL` address; nothing on screen adds or changes one. */
export function isAdminEmail(email: string): boolean {
  const admin = adminEmail();
  return admin !== undefined && email.trim().toLowerCase() === admin;
}

/** An address the environment lets in: the admin's, or one of the bootstrap allowlist. */
export const isEnvironmentEmail = (email: string): boolean => isAdminEmail(email) || isAllowedEmail(email);

/** Puts the account on the allowlist with the address it signed in with (no-op when it is already there). */
export async function recordAllowedAccount(tx: Transaction, userId: string, email: string): Promise<void> {
  await tx.insert(allowedAccounts).values({ ownerId: userId, email: normalize(email) }).onConflictDoNothing({ target: allowedAccounts.ownerId });
}

export async function isOnAllowlist(tx: Transaction, userId: string): Promise<boolean> {
  const [row] = await tx.select({ ownerId: allowedAccounts.ownerId }).from(allowedAccounts).where(eq(allowedAccounts.ownerId, userId));
  return row !== undefined;
}

/**
 * Uses the invite `token` names for `userId`, signing in as `email`. One
 * statement checks and uses it: unused, not revoked, not expired (by the
 * database clock) and either unbound or bound to `email`. A concurrent
 * sign-in with the same token waits on the row and then finds it used, so an
 * invite registers at most one account. Every way to fail is the same `false`.
 */
export async function redeemInvite(tx: Transaction, token: string, account: { userId: string; email: string }): Promise<boolean> {
  if (!isInviteTokenShape(token)) return false;
  const rows = await tx
    .update(invites)
    .set({ usedAt: sql`now()`, usedBy: account.userId, version: sql`${invites.version} + 1` })
    .where(
      and(
        eq(invites.tokenHash, hashInviteToken(token)),
        isNull(invites.usedAt),
        isNull(invites.revokedAt),
        gt(invites.expiresAt, sql`now()`),
        or(isNull(invites.email), eq(invites.email, normalize(account.email))),
      ),
    )
    .returning({ id: invites.id });
  return rows.length === 1;
}
