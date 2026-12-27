import "server-only";

import { and, eq, gt, lte, sql } from "drizzle-orm";

import { getDb } from "@/server/db/client";
import { allowedAccounts, authSessions } from "@/server/db/schema";
import type { Transaction } from "@/server/http";

import { isEnvironmentEmail, purgeEndedInvites } from "./access";
import { sessionSecret } from "./config";
import { readSessionCookie } from "./cookie";
import { hashSessionTokenWith, newSessionToken, SESSION_TTL_DAYS } from "./session-token";

/** Database-backed login sessions; the cookie holds a random token, the row its keyed hash. */

export const hashSessionToken = (token: string) => hashSessionTokenWith(sessionSecret(), token);

export type CreatedSession = { token: string; sessionId: string; expiresAt: Date };

/** Expired sessions of other users deleted per sign-in (bounded, like the idempotency sweep). */
const SESSION_SWEEP_BATCH = 100;

/** `email` is the verified token's address: the session row is the only place it is stored (SEC-7). */
export async function createSession(tx: Transaction, userId: string, email: string): Promise<CreatedSession> {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  // Housekeeping: expired sessions are no longer useful to anyone, and each holds an address (SEC-7).
  // All of this user's, then up to a batch of anyone's, oldest first; rows another sign-in is
  // deleting are skipped, so concurrent sign-ins never wait on each other.
  await tx.delete(authSessions).where(and(eq(authSessions.ownerId, userId), lte(authSessions.expiresAt, new Date())));
  await tx.execute(sql`
    DELETE FROM ${authSessions}
    WHERE id IN (
      SELECT id FROM ${authSessions}
      WHERE expires_at <= now()
      ORDER BY expires_at
      LIMIT ${SESSION_SWEEP_BATCH}
      FOR UPDATE SKIP LOCKED
    )
  `);
  // The same for invites that ended unused long enough ago (INV-4: the privacy policy promises it).
  await purgeEndedInvites(tx);
  const [row] = await tx
    .insert(authSessions)
    .values({ ownerId: userId, tokenHash: hashSessionToken(token), expiresAt, email })
    .returning({ id: authSessions.id });
  return { token, sessionId: row!.id, expiresAt };
}

export type SessionState =
  | { state: "none" }
  /** A cookie was sent but names no live session: expired, signed out elsewhere or deleted. */
  | { state: "expired" }
  | { state: "active"; sessionId: string; userId: string; email: string };

/**
 * The live session for a cookie token. Access is checked on every request:
 * the address the session signed in with is the admin's or in
 * `STEADUM_ALLOWED_EMAILS`, or
 * the account is on the database allowlist (INV-2). An account on neither
 * (its address removed from the environment before it was ever recorded, or
 * its allowlist row gone) loses every session at once.
 */
export async function resolveSessionToken(token: string | undefined): Promise<SessionState> {
  if (!token) return { state: "none" };
  const [row] = await getDb()
    .select({ sessionId: authSessions.id, userId: authSessions.ownerId, email: authSessions.email, listed: allowedAccounts.ownerId })
    .from(authSessions)
    .leftJoin(allowedAccounts, eq(allowedAccounts.ownerId, authSessions.ownerId))
    .where(and(eq(authSessions.tokenHash, hashSessionToken(token)), gt(authSessions.expiresAt, new Date())));
  if (!row || !(row.listed !== null || isEnvironmentEmail(row.email))) return { state: "expired" };
  return { state: "active", sessionId: row.sessionId, userId: row.userId, email: row.email };
}

export function sessionFromRequest(request: Request): Promise<SessionState> {
  return resolveSessionToken(readSessionCookie(request.headers.get("cookie")));
}


/** Deletes the session a cookie token names, live or expired. */
export async function deleteSessionByToken(tx: Transaction, token: string): Promise<void> {
  await tx.delete(authSessions).where(eq(authSessions.tokenHash, hashSessionToken(token)));
}
