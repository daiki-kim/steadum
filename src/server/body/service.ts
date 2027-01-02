import { and, asc, desc, eq, gte, lt, lte, ne, sql } from "drizzle-orm";

import { bodyRecords } from "@/server/db/schema";
import { updateVersioned, validationFailed, versionConflict } from "@/server/http";
import { ownerToday, type Executor } from "@/server/targets";
import {
  BODY_LIST_LIMIT_DEFAULT,
  TREND_DEFAULT_DAYS,
  TREND_MAX_DAYS,
  type BodyRecord,
  type BodyRecordList,
  type BodyTrend,
  type TrendSummary,
} from "@/shared/body";
import { addDays, compareDate } from "@/shared/time";

import { presentRecord, type BodyRecordValues } from "./schema";

const ownedOn = (ownerId: string, date: string) => and(eq(bodyRecords.ownerId, ownerId), eq(bodyRecords.localDate, date));

const loadOwned = (db: Executor, ownerId: string, date: string) =>
  db
    .select()
    .from(bodyRecords)
    .where(ownedOn(ownerId, date))
    .then((rows) => rows[0]);

/** The owner's record of `date`, or `null`. */
export async function getRecord(db: Executor, ownerId: string, date: string): Promise<BodyRecord | null> {
  const [row] = await db.select().from(bodyRecords).where(ownedOn(ownerId, date));
  return row ? presentRecord(row) : null;
}

/** The owner's records dated before `before` (all when omitted), newest first, `limit` at a time. */
export async function listRecords(
  db: Executor,
  ownerId: string,
  options: { before?: string; limit?: number } = {},
  now: Date = new Date(),
): Promise<BodyRecordList> {
  const limit = options.limit ?? BODY_LIST_LIMIT_DEFAULT;
  const owned = eq(bodyRecords.ownerId, ownerId);
  const rows = await db
    .select()
    .from(bodyRecords)
    .where(options.before ? and(owned, lt(bodyRecords.localDate, options.before)) : owned)
    .orderBy(desc(bodyRecords.localDate))
    .limit(limit + 1);
  return {
    today: await ownerToday(db, ownerId, now),
    items: rows.slice(0, limit).map(presentRecord),
    hasMore: rows.length > limit,
  };
}

/**
 * Saves the owner's record of `date` (one per local date, spec 8.1).
 *
 * `expectedVersion` is the version of that day's record the client based its
 * input on, or `null` when it saw none. With `null`, a new record is created;
 * if the day already has one (another tab, or a re-entry the client did not
 * confirm), nothing is written and a 409 `version_conflict` carries the
 * existing record so the screen can ask before overwriting it. With a number,
 * only the record still at that version is updated (the version is in the
 * WHERE); a newer one is a 409, a deleted one a 404.
 *
 * A date after today in the owner's time zone is refused (422 on `date`), as
 * for meals (spec 7.4).
 *
 * `firstOfKind` (MOTION-3): a created record is the first of its kind when the
 * owner has no record of another day. It is read in this transaction without a
 * per-owner lock, so two creates of different days whose transactions overlap
 * can both be first (the weaker rule). An update is never first.
 */
export async function saveRecord(
  db: Executor,
  ownerId: string,
  date: string,
  values: BodyRecordValues,
  expectedVersion: number | null,
  now: Date = new Date(),
): Promise<{ record: BodyRecord; created: boolean; firstOfKind: boolean }> {
  const today = await ownerToday(db, ownerId, now);
  if (compareDate(date, today) > 0) throw validationFailed({ date: "Must not be after today." });
  const owned = ownedOn(ownerId, date);

  if (expectedVersion !== null) {
    const row = await updateVersioned({
      update: () =>
        db
          .update(bodyRecords)
          .set({ ...values, version: sql`${bodyRecords.version} + 1`, updatedAt: sql`now()` })
          .where(and(owned, eq(bodyRecords.version, expectedVersion)))
          .returning()
          .then((rows) => rows[0]),
      load: () => loadOwned(db, ownerId, date),
      represent: presentRecord,
    });
    return { record: presentRecord(row), created: false, firstOfKind: false };
  }

  const [row] = await db
    .insert(bodyRecords)
    .values({ ownerId, localDate: date, ...values })
    .onConflictDoNothing({ target: [bodyRecords.ownerId, bodyRecords.localDate] })
    .returning();
  if (row) return { record: presentRecord(row), created: true, firstOfKind: !(await hasRecordBesides(db, ownerId, date)) };
  const [existing] = await db.select().from(bodyRecords).where(owned);
  if (!existing) throw new Error("body record vanished after a conflicting insert");
  throw versionConflict(presentRecord(existing));
}

/** Whether the owner has a record of a day other than `date`. */
async function hasRecordBesides(db: Executor, ownerId: string, date: string): Promise<boolean> {
  const other = db
    .select({ one: sql`1` })
    .from(bodyRecords)
    .where(and(eq(bodyRecords.ownerId, ownerId), ne(bodyRecords.localDate, date)));
  const [found] = await db.execute<{ found: boolean }>(sql`SELECT EXISTS (${other}) AS found`);
  return found?.found === true;
}

/**
 * Deletes the owner's record of `date` if it is still at `expectedVersion`
 * (the version the user confirmed deleting; the version is in the WHERE). A
 * record corrected or re-entered since is a 409 `version_conflict` with the
 * record as it is now, and is kept; no record is a 404.
 */
export async function deleteRecord(db: Executor, ownerId: string, date: string, expectedVersion: number): Promise<void> {
  await updateVersioned({
    update: () =>
      db
        .delete(bodyRecords)
        .where(and(ownedOn(ownerId, date), eq(bodyRecords.version, expectedVersion)))
        .returning()
        .then((rows) => rows[0]),
    load: () => loadOwned(db, ownerId, date),
    represent: presentRecord,
  });
}

/** Rounds away binary noise (70.3 - 70.1 = 0.19999…) to the column's scale. */
const roundTo = (value: number, places: number) => Number(value.toFixed(places));

function summarize(points: Array<{ date: string; value: number | null }>, places: number): TrendSummary {
  const measured = points.filter((point): point is { date: string; value: number } => point.value !== null);
  const start = measured[0];
  const latest = measured.at(-1);
  if (!start || !latest) return null;
  return { start, latest, change: roundTo(latest.value - start.value, places) };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar days from `a` to `b` (both valid `YYYY-MM-DD`). */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

function defaultFrom(to: string): string {
  try {
    return addDays(to, -(TREND_DEFAULT_DAYS - 1));
  } catch {
    // `to` within the first days of the supported calendar (year 0100).
    throw validationFailed({ to: "Must leave room for the default period." });
  }
}

/**
 * Weight and body fat percentage over `from`..`to` (inclusive, local dates) with the
 * period's start, latest and change values (spec 8.2). The start of a series is its
 * first day with a value in the period, so a period whose first records have
 * no body fat percentage starts the body fat series at its first measured day.
 *
 * Defaults: `to` = today (owner's time zone), `from` = `TREND_DEFAULT_DAYS`
 * days ending at `to`. `from` after `to` or a span over `TREND_MAX_DAYS` is 422.
 */
export async function getTrend(
  db: Executor,
  ownerId: string,
  range: { from?: string; to?: string } = {},
  now: Date = new Date(),
): Promise<BodyTrend> {
  const to = range.to ?? (await ownerToday(db, ownerId, now));
  const from = range.from ?? defaultFrom(to);
  if (compareDate(from, to) > 0) throw validationFailed({ from: "Must not be after `to`." });
  if (daysBetween(from, to) + 1 > TREND_MAX_DAYS) {
    throw validationFailed({ from: `The period must be at most ${TREND_MAX_DAYS} days.` });
  }
  const rows = await db
    .select()
    .from(bodyRecords)
    .where(and(eq(bodyRecords.ownerId, ownerId), gte(bodyRecords.localDate, from), lte(bodyRecords.localDate, to)))
    .orderBy(asc(bodyRecords.localDate));
  const points = rows.map((row) => ({ date: row.localDate, weightKg: row.weightKg, bodyFatPercent: row.bodyFatPercent }));
  return {
    from,
    to,
    points,
    weight: summarize(points.map((p) => ({ date: p.date, value: p.weightKg })), 3),
    bodyFat: summarize(points.map((p) => ({ date: p.date, value: p.bodyFatPercent })), 1),
  };
}
