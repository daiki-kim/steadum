import { sql } from "drizzle-orm";
import { check, date, index, numeric, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";

import { createdAt, id, kg, oneOf, timestamptz, updatedAt, version } from "./columns";
import { BODY_GOAL_STATUSES } from "./enums";
import { ownerId } from "./users";

const percent = (name: string) => numeric(name, { precision: 4, scale: 1, mode: "number" });

/** One body composition record per user per local date (spec 8.1). */
export const bodyRecords = pgTable(
  "body_records",
  {
    id: id(),
    ownerId: ownerId(),
    localDate: date("local_date", { mode: "string" }).notNull(),
    weightKg: kg("weight_kg").notNull(),
    bodyFatPercent: percent("body_fat_percent"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("body_record_weight_positive", sql`${t.weightKg} > 0`),
    check("body_record_body_fat_range", sql`${t.bodyFatPercent} >= 0 AND ${t.bodyFatPercent} <= 100`),
    unique("body_record_one_per_owner_date").on(t.ownerId, t.localDate),
  ],
);

/** Body goals (spec 9.1). At most one active goal per user. */
export const bodyGoals = pgTable(
  "body_goals",
  {
    id: id(),
    ownerId: ownerId(),
    targetWeightKg: kg("target_weight_kg").notNull(),
    targetBodyFatPercent: percent("target_body_fat_percent"),
    deadline: date("deadline", { mode: "string" }),
    status: text("status", { enum: BODY_GOAL_STATUSES }).notNull(),
    /** Snapshot of the latest body record when the goal started; NULL if there was none. */
    startWeightKg: kg("start_weight_kg"),
    startBodyFatPercent: percent("start_body_fat_percent"),
    startedAt: timestamptz("started_at").notNull().defaultNow(),
    endedAt: timestamptz("ended_at"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("body_goal_status_valid", oneOf(t.status, BODY_GOAL_STATUSES)),
    check("body_goal_ended_iff_closed", sql`(${t.status} = 'active') = (${t.endedAt} IS NULL)`),
    check("body_goal_target_weight_positive", sql`${t.targetWeightKg} > 0`),
    check(
      "body_goal_target_body_fat_range",
      sql`${t.targetBodyFatPercent} >= 0 AND ${t.targetBodyFatPercent} <= 100`,
    ),
    check("body_goal_start_weight_positive", sql`${t.startWeightKg} > 0`),
    check("body_goal_start_body_fat_range", sql`${t.startBodyFatPercent} >= 0 AND ${t.startBodyFatPercent} <= 100`),
    uniqueIndex("body_goal_one_active_per_owner").on(t.ownerId).where(sql`${t.status} = 'active'`),
    index("body_goals_owner_idx").on(t.ownerId),
  ],
);
