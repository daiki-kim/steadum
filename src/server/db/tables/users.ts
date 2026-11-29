import { sql } from "drizzle-orm";
import { check, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";

import { createdAt, id, oneOf, timestamptz, updatedAt, version } from "./columns";
import { ACTIVITY_FACTOR_MAX, ACTIVITY_FACTOR_MIN, BMR_SEXES, LOCALES } from "./enums";

export const users = pgTable(
  "users",
  {
    id: id(),
    googleSub: text("google_sub").notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique("users_google_sub_unique").on(t.googleSub)],
);

/** The owner FK every owned table carries. Withdrawal deletes the user and cascades (spec 12.3). */
export const ownerId = () =>
  uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

/** Owner FK for catalog tables, where NULL means the shared, read-only catalog row (spec 4.2). */
export const catalogOwnerId = () => uuid("owner_id").references(() => users.id, { onDelete: "cascade" });

/**
 * A login session. Only the hash of the cookie token is stored. The email is
 * the verified token's address at sign-in: the only stored copy (SEC-7), read
 * for the per-request allow-list check, the settings screen and the export,
 * and gone with the session (sign-out, expiry, withdrawal).
 */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: id(),
    ownerId: ownerId(),
    tokenHash: text("token_hash").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
    email: text("email").notNull(),
    /** Set by a fresh Google sign-in; withdrawal requires a recent value (spec 12.3). */
    reauthenticatedAt: timestamptz("reauthenticated_at"),
  },
  (t) => [unique("auth_session_token_hash_unique").on(t.tokenHash), index("auth_sessions_owner_idx").on(t.ownerId)],
);

export const profiles = pgTable(
  "profiles",
  {
    ownerId: ownerId().primaryKey(),
    locale: text("locale", { enum: LOCALES }).notNull().default("ja"),
    timezone: text("timezone").notNull().default("Asia/Tokyo"),
    heightCm: numeric("height_cm", { precision: 5, scale: 1, mode: "number" }),
    birthDate: date("birth_date", { mode: "string" }),
    /** NULL = not set; BMR/TDEE are not calculated (spec 4.3). */
    bmrSex: text("bmr_sex", { enum: BMR_SEXES }),
    activityFactor: numeric("activity_factor", { precision: 3, scale: 2, mode: "number" }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("profile_locale_valid", oneOf(t.locale, LOCALES)),
    check("profile_bmr_sex_valid", oneOf(t.bmrSex, BMR_SEXES)),
    check(
      "profile_activity_factor_range",
      sql`${t.activityFactor} BETWEEN ${sql.raw(String(ACTIVITY_FACTOR_MIN))} AND ${sql.raw(String(ACTIVITY_FACTOR_MAX))}`,
    ),
    check("profile_height_positive", sql`${t.heightCm} > 0`),
  ],
);

/**
 * Responses recorded for `Idempotency-Key` replays (spec 13). `route_key`
 * must include the resource id for item routes, not just the route pattern.
 */
export const idempotencyRecords = pgTable(
  "idempotency_records",
  {
    ownerId: ownerId(),
    routeKey: text("route_key").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    responseStatus: integer("response_status").notNull(),
    responseBody: jsonb("response_body").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (t) => [
    primaryKey({ name: "idempotency_records_pkey", columns: [t.ownerId, t.routeKey, t.idempotencyKey] }),
    index("idempotency_records_expires_idx").on(t.expiresAt),
  ],
);
