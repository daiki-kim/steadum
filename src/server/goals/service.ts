import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";

import { bodyGoals, bodyRecords, profiles } from "@/server/db/schema";
import { HttpError, updateVersioned, validationFailed } from "@/server/http";
import type { Executor } from "@/server/targets";
import { PAST_GOALS_LIMIT, type BodyGoal, type BodyGoalEndStatus, type BodyGoalsView, type LatestValue } from "@/shared/goals";
import { DEFAULT_TIME_ZONE } from "@/shared/profile/time-zones";
import { compareDate, normalizeTimeZone, todayIn, toLocalDate } from "@/shared/time";

import type { StartGoalValues } from "./schema";

type GoalRow = typeof bodyGoals.$inferSelect;

/** The owner's time zone (an unknown or missing one falls back to the default, as for Today). */
async function ownerZone(db: Executor, ownerId: string): Promise<string> {
  const [profile] = await db.select({ timezone: profiles.timezone }).from(profiles).where(eq(profiles.ownerId, ownerId));
  return (profile && normalizeTimeZone(profile.timezone)) ?? DEFAULT_TIME_ZONE;
}

export function presentGoal(row: GoalRow, zone: string): BodyGoal {
  return {
    id: row.id,
    targetWeightKg: row.targetWeightKg,
    targetBodyFatPercent: row.targetBodyFatPercent,
    deadline: row.deadline,
    status: row.status,
    startWeightKg: row.startWeightKg,
    startBodyFatPercent: row.startBodyFatPercent,
    startedAt: row.startedAt.toISOString(),
    startedOn: toLocalDate(row.startedAt, zone),
    endedAt: row.endedAt?.toISOString() ?? null,
    endedOn: row.endedAt ? toLocalDate(row.endedAt, zone) : null,
    version: row.version,
  };
}

/**
 * Current values (spec 9.2): the newest record's weight, and the newest body fat
 * percentage among the records that have one (a day recorded without body fat
 * does not blank it). `lock` takes `FOR SHARE` on the rows read, for a snapshot (lessons).
 */
async function latestValues(db: Executor, ownerId: string, lock = false): Promise<BodyGoalsView["current"]> {
  const owned = eq(bodyRecords.ownerId, ownerId);
  const weightQuery = db
    .select({ date: bodyRecords.localDate, value: bodyRecords.weightKg })
    .from(bodyRecords)
    .where(owned)
    .orderBy(desc(bodyRecords.localDate))
    .limit(1);
  const fatQuery = db
    .select({ date: bodyRecords.localDate, value: bodyRecords.bodyFatPercent })
    .from(bodyRecords)
    .where(and(owned, isNotNull(bodyRecords.bodyFatPercent)))
    .orderBy(desc(bodyRecords.localDate))
    .limit(1);
  const [weight] = await (lock ? weightQuery.for("share") : weightQuery);
  const [fat] = await (lock ? fatQuery.for("share") : fatQuery);
  return {
    weight: weight ? { date: weight.date, value: weight.value } : null,
    bodyFat: fat && fat.value !== null ? ({ date: fat.date, value: fat.value } satisfies LatestValue) : null,
  };
}

/** `GET /api/v1/body-goals`: the active goal, the ended ones and the current values. */
export async function getGoals(db: Executor, ownerId: string, now: Date = new Date()): Promise<BodyGoalsView> {
  const zone = await ownerZone(db, ownerId);
  const owned = eq(bodyGoals.ownerId, ownerId);
  const [active] = await db
    .select()
    .from(bodyGoals)
    .where(and(owned, eq(bodyGoals.status, "active")));
  const past = await db
    .select()
    .from(bodyGoals)
    .where(and(owned, ne(bodyGoals.status, "active")))
    .orderBy(desc(bodyGoals.endedAt), desc(bodyGoals.id))
    .limit(PAST_GOALS_LIMIT);
  return {
    today: todayIn(zone, now),
    current: await latestValues(db, ownerId),
    active: active ? presentGoal(active, zone) : null,
    past: past.map((row) => presentGoal(row, zone)),
  };
}

/**
 * 409 `active_goal_exists`: spec 9.1 allows one active goal; the client ends
 * it (achieved / cancelled) before starting another. Concurrent starts that both pass
 * the check meet the partial unique index, which the route maps to the same code.
 */
export const activeGoalExists = () => new HttpError(409, "active_goal_exists", "Another body goal is in progress. End it first.");

/**
 * Starts a goal with the latest weight and body fat percentage as its start values
 * (`null` when the owner has no record yet). A deadline before today (owner's time
 * zone) is 422.
 */
export async function startGoal(db: Executor, ownerId: string, values: StartGoalValues, now: Date = new Date()): Promise<BodyGoal> {
  const zone = await ownerZone(db, ownerId);
  if (values.deadline && compareDate(values.deadline, todayIn(zone, now)) < 0) {
    throw validationFailed({ deadline: "Must not be before today." });
  }
  const [existing] = await db
    .select({ id: bodyGoals.id })
    .from(bodyGoals)
    .where(and(eq(bodyGoals.ownerId, ownerId), eq(bodyGoals.status, "active")));
  if (existing) throw activeGoalExists();

  const start = await latestValues(db, ownerId, true);
  const [row] = await db
    .insert(bodyGoals)
    .values({
      ownerId,
      targetWeightKg: values.targetWeightKg,
      targetBodyFatPercent: values.targetBodyFatPercent ?? null,
      deadline: values.deadline ?? null,
      status: "active",
      startWeightKg: start.weight?.value ?? null,
      startBodyFatPercent: start.bodyFat?.value ?? null,
      startedAt: now,
    })
    .returning();
  if (!row) throw new Error("body goal insert returned nothing");
  return presentGoal(row, zone);
}

/**
 * Ends the owner's active goal `goalId` as achieved or cancelled, if it is still at
 * `expectedVersion` and active (both in the WHERE). A goal ended or changed
 * since is a 409 `version_conflict` with the goal as it is now; an unknown
 * or another user's goal is 404.
 */
export async function endGoal(
  db: Executor,
  ownerId: string,
  goalId: string,
  status: BodyGoalEndStatus,
  expectedVersion: number,
  now: Date = new Date(),
): Promise<BodyGoal> {
  const zone = await ownerZone(db, ownerId);
  const owned = and(eq(bodyGoals.id, goalId), eq(bodyGoals.ownerId, ownerId));
  const row = await updateVersioned({
    update: () =>
      db
        .update(bodyGoals)
        .set({ status, endedAt: now, version: sql`${bodyGoals.version} + 1`, updatedAt: sql`now()` })
        .where(and(owned, eq(bodyGoals.version, expectedVersion), eq(bodyGoals.status, "active")))
        .returning()
        .then((rows) => rows[0]),
    load: () =>
      db
        .select()
        .from(bodyGoals)
        .where(owned)
        .then((rows) => rows[0]),
    represent: (latest) => presentGoal(latest, zone),
  });
  return presentGoal(row, zone);
}
