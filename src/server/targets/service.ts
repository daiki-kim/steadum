import { and, desc, eq, gt, lte, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { nutritionTargets, profiles } from "@/server/db/schema";
import { versionConflict, type Transaction } from "@/server/http";
import { ageOn } from "@/shared/metabolism";
import { gramsFromSplit } from "@/shared/nutrition-targets";
import { normalizeTimeZone, todayIn } from "@/shared/time";

import { presentTarget, type NutritionTarget, type TargetValues } from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

/** Zone used when the owner has no profile row yet (the `profiles.timezone` default). */
const DEFAULT_TIME_ZONE = "Asia/Tokyo";

/** Today's date in the owner's time zone (`profiles.timezone`), and the age in full years on it (`null` without a birth date). */
export async function ownerDay(db: Executor, ownerId: string, now: Date = new Date()): Promise<{ today: string; ageYears: number | null }> {
  const [profile] = await db
    .select({ timezone: profiles.timezone, birthDate: profiles.birthDate })
    .from(profiles)
    .where(eq(profiles.ownerId, ownerId));
  // A zone Intl no longer knows must not turn every target read into a 500.
  const zone = (profile && normalizeTimeZone(profile.timezone)) ?? DEFAULT_TIME_ZONE;
  const today = todayIn(zone, now);
  return { today, ageYears: profile?.birthDate ? ageOn(profile.birthDate, today) : null };
}

/** Today's date in the owner's time zone (`profiles.timezone`). */
export async function ownerToday(db: Executor, ownerId: string, now: Date = new Date()): Promise<string> {
  return (await ownerDay(db, ownerId, now)).today;
}

/** The set in force on `date`: the latest one whose effective date is on or before it (spec 7.6). */
export async function getTargetForDate(db: Executor, ownerId: string, date: string): Promise<NutritionTarget | null> {
  const [row] = await db
    .select()
    .from(nutritionTargets)
    .where(and(eq(nutritionTargets.ownerId, ownerId), lte(nutritionTargets.effectiveFrom, date)))
    .orderBy(desc(nutritionTargets.effectiveFrom))
    .limit(1);
  return row ? presentTarget(row) : null;
}

/** The one set in force today in the owner's time zone. */
export async function getCurrentTarget(
  db: Executor,
  ownerId: string,
  now: Date = new Date(),
): Promise<{ today: string; target: NutritionTarget | null }> {
  const today = await ownerToday(db, ownerId, now);
  return { today, target: await getTargetForDate(db, ownerId, today) };
}

/** Every set of the owner, newest effective date first (for progress charts and the export). */
export async function listTargets(db: Executor, ownerId: string): Promise<NutritionTarget[]> {
  const rows = await db
    .select()
    .from(nutritionTargets)
    .where(eq(nutritionTargets.ownerId, ownerId))
    .orderBy(desc(nutritionTargets.effectiveFrom));
  return rows.map(presentTarget);
}

/**
 * Saves `values` (kcal and the split; the grams are derived here with the
 * same rule as the editor's preview) as the set in force from today (owner's time zone) on.
 * Earlier days keep the set that was in force then.
 *
 * `expectedVersion` is the version of today's set the client based its edit
 * on, or `null` when it saw no set starting today. When today's set exists and
 * its version differs (another tab saved first), nothing is written and a 409
 * `version_conflict` carrying today's set is thrown. A save that starts a new
 * set (no set starts today yet) needs no check: earlier sets are never changed.
 *
 * Sets dated after today can only be left behind by a time zone change; the
 * owner's are removed so the saved set is the current one from now on.
 */
export async function setTarget(
  db: Executor,
  ownerId: string,
  values: TargetValues,
  expectedVersion: number | null,
  now: Date = new Date(),
): Promise<{ target: NutritionTarget; created: boolean }> {
  const today = await ownerToday(db, ownerId, now);
  const stored = { ...values, ...gramsFromSplit(values.calories, values) };
  const owned = eq(nutritionTargets.ownerId, ownerId);
  const todays = and(owned, eq(nutritionTargets.effectiveFrom, today));
  await db.delete(nutritionTargets).where(and(owned, gt(nutritionTargets.effectiveFrom, today)));

  if (expectedVersion !== null) {
    // The version is part of the WHERE, so a save that waited on another
    // transaction's update re-checks it against the committed row (no lost update).
    const [row] = await db
      .update(nutritionTargets)
      .set({ ...stored, version: sql`${nutritionTargets.version} + 1`, updatedAt: sql`now()` })
      .where(and(todays, eq(nutritionTargets.version, expectedVersion)))
      .returning();
    if (row) return { target: presentTarget(row), created: false };
    const [current] = await db.select().from(nutritionTargets).where(todays);
    if (current) throw versionConflict(presentTarget(current));
    // No set starts today: the version was of an earlier day's set, so start a new one.
  }

  const [row] = await db
    .insert(nutritionTargets)
    .values({ ownerId, effectiveFrom: today, ...stored })
    .onConflictDoNothing({ target: [nutritionTargets.ownerId, nutritionTargets.effectiveFrom] })
    .returning();
  if (row) return { target: presentTarget(row), created: true };
  // Today's set already exists: the client did not base its edit on it (it
  // sent null), or a concurrent first save of the day committed before us.
  const [winner] = await db.select().from(nutritionTargets).where(todays);
  if (!winner) throw new Error("nutrition target vanished after a conflicting insert");
  throw versionConflict(presentTarget(winner));
}
