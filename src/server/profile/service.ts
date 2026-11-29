import { and, eq, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { profiles } from "@/server/db/schema";
import { updateVersioned, validationFailed, type Transaction } from "@/server/http";
import { birthDateProblem, DEFAULT_TIME_ZONE, type Profile } from "@/shared/profile";
import { normalizeTimeZone, todayIn } from "@/shared/time";

import { DEFAULT_PROFILE, presentProfile, type ProfilePatch } from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

/** The owner's profile; the defaults when the row does not exist yet. */
export async function getProfile(db: Executor, ownerId: string): Promise<Profile> {
  const [row] = await db.select().from(profiles).where(eq(profiles.ownerId, ownerId));
  return row ? presentProfile(row) : DEFAULT_PROFILE;
}

/**
 * Applies `patch` when the profile is still at `patch.version` (409
 * `version_conflict` with the latest profile otherwise). The version is in the
 * UPDATE's WHERE, so a save that waited on a concurrent one is re-checked
 * against the committed row. A missing row is created with the defaults first,
 * so a first-time user saves against version 1 like everyone else.
 */
export async function updateProfile(db: Executor, ownerId: string, patch: ProfilePatch, now: Date = new Date()): Promise<Profile> {
  const { version, ...changes } = patch;
  await db.insert(profiles).values({ ownerId }).onConflictDoNothing({ target: profiles.ownerId });
  const owned = eq(profiles.ownerId, ownerId);

  if (changes.birthDate) {
    const [current] = await db.select({ timezone: profiles.timezone }).from(profiles).where(owned);
    const zone = changes.timezone ?? (current && normalizeTimeZone(current.timezone)) ?? DEFAULT_TIME_ZONE;
    if (birthDateProblem(changes.birthDate, todayIn(zone, now)) === "future") {
      throw validationFailed({ birthDate: "Must not be after today." });
    }
  }

  const row = await updateVersioned({
    update: () =>
      db
        .update(profiles)
        .set({ ...changes, version: sql`${profiles.version} + 1`, updatedAt: sql`now()` })
        .where(and(owned, eq(profiles.version, version)))
        .returning()
        .then((rows) => rows[0]),
    load: () =>
      db
        .select()
        .from(profiles)
        .where(owned)
        .then((rows) => rows[0]),
    represent: presentProfile,
  });
  return presentProfile(row);
}
