import { sql } from "drizzle-orm";
import { check, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";

import { createdAt, id, timestamptz, version } from "./columns";
import { ownerId, users } from "./users";

/**
 * Invite links (spec 4.4, INV-2). Only the keyed hash of the link's token is
 * stored. An invite is usable once, until `expires_at` (7 days after it was
 * issued), unless revoked; when `email` is set only that address may use it.
 * Using it sets `used_at` and `used_by` in the same statement that checks
 * the conditions, so two sign-ins can never both use one invite.
 *
 * `used_by` cascades: withdrawing the invited account (spec 12.3) deletes the
 * invite it used, and with it the address the invite was bound to.
 */
export const invites = pgTable(
  "invites",
  {
    id: id(),
    tokenHash: text("token_hash").notNull(),
    /** Lower-case address the invite is bound to; NULL = any Google account. */
    email: text("email"),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
    usedAt: timestamptz("used_at"),
    usedBy: uuid("used_by").references(() => users.id, { onDelete: "cascade" }),
    revokedAt: timestamptz("revoked_at"),
    version: version(),
  },
  (t) => [
    unique("invites_token_hash_unique").on(t.tokenHash),
    index("invites_created_idx").on(t.createdAt),
    check("invites_email_lower_case", sql`${t.email} = lower(${t.email})`),
    check("invites_used_or_revoked", sql`${t.usedAt} IS NULL OR ${t.revokedAt} IS NULL`),
    check("invites_used_by_with_used_at", sql`(${t.usedAt} IS NULL) = (${t.usedBy} IS NULL)`),
  ],
);

/**
 * The allowlist (spec 2.3, 4.4): the accounts that may sign in besides the
 * admin (`STEADUM_ADMIN_EMAIL`) and the addresses in `STEADUM_ALLOWED_EMAILS`.
 * One row per user, written when an invite is used, or when an address
 * from the environment signs in (the
 * environment is also the allowlist's initial registration). `email` is the
 * address the account registered with, the only thing the admin sees with the
 * date. Withdrawal deletes the row (owner cascade).
 */
export const allowedAccounts = pgTable(
  "allowed_accounts",
  {
    ownerId: ownerId().primaryKey(),
    email: text("email").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("allowed_accounts_created_idx").on(t.createdAt)],
);
