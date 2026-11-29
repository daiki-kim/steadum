import { and, asc, desc, eq, gt, gte, lte, sql } from "drizzle-orm";

import { foodEntries, nutritionTargets } from "@/server/db/schema";
import { validationFailed } from "@/server/http";
import { ownerToday, type Executor } from "@/server/targets";
import {
  NUTRITION_TREND_DEFAULT_DAYS,
  NUTRITION_TREND_MAX_DAYS,
  TREND_NUTRIENTS,
  type NutritionTrend,
  type NutritionTrendDay,
  type TrendNutrient,
  type TrendTarget,
  type TrendTargetValues,
} from "@/shared/nutrition-trend";
import { addDays, compareDate } from "@/shared/time";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar days from `a` to `b` (both valid `YYYY-MM-DD`). */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

function defaultFrom(to: string): string {
  try {
    return addDays(to, -(NUTRITION_TREND_DEFAULT_DAYS - 1));
  } catch {
    // `to` within the first days of the supported calendar (year 0100).
    throw validationFailed({ to: "Must leave room for the default period." });
  }
}

/**
 * Per local date with entries, each nutrient's sum of the known values and
 * the number of entries lacking it. The period is a range predicate on the
 * `(owner_id, local_date)` index; `local_date` is already the owner's local
 * day (stored with the entry), so no time-zone arithmetic happens here.
 */
async function dailyTotals(db: Executor, ownerId: string, from: string, to: string) {
  const sumOf = (key: TrendNutrient) => sql<string | null>`sum(${foodEntries[key]})`;
  const missingOf = (key: TrendNutrient) => sql<number>`(count(*) FILTER (WHERE ${foodEntries[key]} IS NULL))::int`;
  return db
    .select({
      date: foodEntries.localDate,
      calories: sumOf("calories"),
      proteinG: sumOf("proteinG"),
      fatG: sumOf("fatG"),
      carbG: sumOf("carbG"),
      caloriesMissing: missingOf("calories"),
      proteinGMissing: missingOf("proteinG"),
      fatGMissing: missingOf("fatG"),
      carbGMissing: missingOf("carbG"),
    })
    .from(foodEntries)
    .where(and(eq(foodEntries.ownerId, ownerId), gte(foodEntries.localDate, from), lte(foodEntries.localDate, to)))
    .groupBy(foodEntries.localDate)
    .orderBy(asc(foodEntries.localDate));
}

const presentTarget = (row: typeof nutritionTargets.$inferSelect): TrendTarget => ({
  effectiveFrom: row.effectiveFrom,
  calories: row.calories,
  proteinG: row.proteinG,
  fatG: row.fatG,
  carbG: row.carbG,
});

/** The set in force on `from` (the latest starting on or before it) and those starting after it up to `to`. */
async function targetsInForce(db: Executor, ownerId: string, from: string, to: string): Promise<TrendTarget[]> {
  const owned = eq(nutritionTargets.ownerId, ownerId);
  const [first] = await db
    .select()
    .from(nutritionTargets)
    .where(and(owned, lte(nutritionTargets.effectiveFrom, from)))
    .orderBy(desc(nutritionTargets.effectiveFrom))
    .limit(1);
  const later = await db
    .select()
    .from(nutritionTargets)
    .where(and(owned, gt(nutritionTargets.effectiveFrom, from), lte(nutritionTargets.effectiveFrom, to)))
    .orderBy(asc(nutritionTargets.effectiveFrom));
  return [...(first ? [first] : []), ...later].map(presentTarget);
}

/** The values of the set in force on `date` among `targets` (oldest first), or `null`. */
function targetOn(targets: readonly TrendTarget[], date: string): TrendTargetValues | null {
  let found: TrendTarget | null = null;
  for (const target of targets) {
    if (compareDate(target.effectiveFrom, date) <= 0) found = target;
    else break;
  }
  return found && { calories: found.calories, proteinG: found.proteinG, fatG: found.fatG, carbG: found.carbG };
}

/**
 * Daily calories and PFC over `from`..`to` (inclusive, local dates) with the
 * target set in force each day (spec 7.6, 7.7). Missing nutrient values are
 * never counted as 0: a total adds the known values and says it is partial.
 *
 * Defaults: `to` = today (owner's time zone), `from` = 30 days ending at `to`.
 * `from` after `to` or a span over `NUTRITION_TREND_MAX_DAYS` is 422.
 */
export async function getNutritionTrend(
  db: Executor,
  ownerId: string,
  range: { from?: string; to?: string } = {},
  now: Date = new Date(),
): Promise<NutritionTrend> {
  const to = range.to ?? (await ownerToday(db, ownerId, now));
  const from = range.from ?? defaultFrom(to);
  if (compareDate(from, to) > 0) throw validationFailed({ from: "Must not be after `to`." });
  if (daysBetween(from, to) + 1 > NUTRITION_TREND_MAX_DAYS) {
    throw validationFailed({ from: `The period must be at most ${NUTRITION_TREND_MAX_DAYS} days.` });
  }
  const [rows, targets] = [await dailyTotals(db, ownerId, from, to), await targetsInForce(db, ownerId, from, to)];
  const days: NutritionTrendDay[] = rows.map((row) => {
    const totals = {} as NutritionTrendDay["totals"];
    for (const key of TREND_NUTRIENTS) {
      // SUM over only missing values is NULL: nothing is known, which is not 0 (spec 7.2).
      totals[key] = { value: row[key] === null ? null : Number(row[key]), complete: row[`${key}Missing`] === 0 };
    }
    return { date: row.date, totals, target: targetOn(targets, row.date) };
  });
  return { from, to, days, targets };
}
