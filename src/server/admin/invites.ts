import "server-only";

import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { hashInviteToken, invitePath, newInviteToken } from "@/server/auth/invite-token";
import { allowedAccounts, invites } from "@/server/db/schema";
import { notFound, updateVersioned, type Transaction } from "@/server/http";

/** An invite is usable for this many days after it is issued (spec 4.4). */
export const INVITE_TTL_DAYS = 7;

/** At most this many invites / allowlist rows are listed (newest first); early access stays far below it. */
export const ADMIN_LIST_LIMIT = 500;

export type InviteStatus = "active" | "used" | "expired" | "revoked";

/** An invite row with `expired` judged by the database clock, the one redemption uses. */
const inviteColumns = {
  id: invites.id,
  email: invites.email,
  createdAt: invites.createdAt,
  expiresAt: invites.expiresAt,
  usedAt: invites.usedAt,
  revokedAt: invites.revokedAt,
  version: invites.version,
  expired: sql<boolean>`${invites.expiresAt} <= now()`.as("expired"),
};

type InviteRow = {
  id: string;
  email: string | null;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  version: number;
  expired: boolean;
};

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

/** What the admin sees of an invite: never its token or hash, and not who used it. */
export function presentInvite(row: InviteRow) {
  const status: InviteStatus = row.revokedAt ? "revoked" : row.usedAt ? "used" : row.expired ? "expired" : "active";
  return {
    id: row.id,
    email: row.email,
    status,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    usedAt: iso(row.usedAt),
    revokedAt: iso(row.revokedAt),
    version: row.version,
  };
}

const returningInvite = {
  id: invites.id,
  email: invites.email,
  createdAt: invites.createdAt,
  expiresAt: invites.expiresAt,
  usedAt: invites.usedAt,
  revokedAt: invites.revokedAt,
  version: invites.version,
  expired: sql<boolean>`${invites.expiresAt} <= now()`,
};

async function loadInvite(tx: Transaction, id: string): Promise<InviteRow | undefined> {
  const [row] = await tx.select(inviteColumns).from(invites).where(eq(invites.id, id));
  return row;
}

/**
 * Issues an invite, optionally bound to `email` (already normalized). The raw
 * token leaves the server only in this response (as the link's path): it is
 * not stored, so it cannot be shown again later.
 */
export async function createInvite(tx: Transaction, email: string | null) {
  const token = newInviteToken();
  const [row] = await tx
    .insert(invites)
    .values({ tokenHash: hashInviteToken(token), email, expiresAt: sql`now() + make_interval(days => ${INVITE_TTL_DAYS})` })
    .returning(returningInvite);
  return { invite: presentInvite(row!), path: invitePath(token) };
}

export async function listInvites(tx: Transaction) {
  const rows = await tx.select(inviteColumns).from(invites).orderBy(desc(invites.createdAt), desc(invites.id)).limit(ADMIN_LIST_LIMIT);
  return rows.map(presentInvite);
}

/**
 * Revokes an unused invite at `version`. Revoking one that is already revoked
 * at that version answers it unchanged; a stale version, or an invite used
 * meanwhile, is 409 `version_conflict` with the current invite.
 */
export async function revokeInvite(tx: Transaction, id: string, version: number) {
  const current = await loadInvite(tx, id);
  if (!current) throw notFound();
  if (current.revokedAt && current.version === version) return presentInvite(current);
  const row = await updateVersioned({
    update: () =>
      tx
        .update(invites)
        .set({ revokedAt: sql`now()`, version: sql`${invites.version} + 1` })
        .where(and(eq(invites.id, id), eq(invites.version, version), isNull(invites.usedAt), isNull(invites.revokedAt)))
        .returning(returningInvite)
        .then((rows) => rows[0]),
    load: () => loadInvite(tx, id),
    represent: presentInvite,
  });
  return presentInvite(row);
}

/** The allowlist as the admin sees it: each account's address and registration date, nothing else (spec 4.4). */
export async function listAllowedAccounts(tx: Transaction) {
  const rows = await tx
    .select({ email: allowedAccounts.email, createdAt: allowedAccounts.createdAt })
    .from(allowedAccounts)
    .orderBy(desc(allowedAccounts.createdAt), desc(allowedAccounts.ownerId))
    .limit(ADMIN_LIST_LIMIT);
  return rows.map((row) => ({ email: row.email, createdAt: row.createdAt.toISOString() }));
}
