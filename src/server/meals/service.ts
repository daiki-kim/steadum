import { and, asc, eq, isNull, or, sql } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { foodEntries, foods, foodServings } from "@/server/db/schema";
import { sourceColumnsOf, sourcesOf } from "@/server/db/tables/meals";
import { HttpError, notFound, updateVersioned, versionConflict, type Transaction } from "@/server/http";
import { getTargetForDate, ownerToday } from "@/server/targets";
import type { Nutrients } from "@/shared/foods";
import { MEALS, scaleNutrients, sumNutrients, type FoodDay, type FoodEntry } from "@/shared/nutrition";
import { compareDate } from "@/shared/time";

import type { CreateEntry, UpdateEntry } from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

type EntryRow = typeof foodEntries.$inferSelect;

function basisOf(row: EntryRow): Nutrients {
  return {
    calories: row.basisCalories,
    proteinG: row.basisProteinG,
    fatG: row.basisFatG,
    carbG: row.basisCarbG,
    sugarG: row.basisSugarG,
    fiberG: row.basisFiberG,
    saltG: row.basisSaltG,
  };
}

/** The basis columns for a food's per-100 values. */
function basisColumns(basis: Nutrients) {
  return {
    basisCalories: basis.calories,
    basisProteinG: basis.proteinG,
    basisFatG: basis.fatG,
    basisCarbG: basis.carbG,
    basisSugarG: basis.sugarG,
    basisFiberG: basis.fiberG,
    basisSaltG: basis.saltG,
  };
}

function present(row: EntryRow): FoodEntry {
  return {
    id: row.id,
    localDate: row.localDate,
    meal: row.meal,
    foodId: row.foodId,
    name: row.nameSnapshot,
    nameEn: row.nameEnSnapshot,
    unit: row.unitSnapshot,
    quantity: row.quantity,
    calories: row.calories,
    proteinG: row.proteinG,
    fatG: row.fatG,
    carbG: row.carbG,
    sugarG: row.sugarG,
    fiberG: row.fiberG,
    saltG: row.saltG,
    basis: basisOf(row),
    sources: sourcesOf(row),
    portionEstimate: row.portionEstimate,
    estimateSnapshot: row.estimateSnapshot,
    version: row.version,
  };
}

/** Intake cannot be logged for a day after today in the owner's time zone (spec 7.4). */
async function refuseFuture(db: Executor, ownerId: string, localDate: string): Promise<void> {
  if (compareDate(localDate, await ownerToday(db, ownerId)) > 0) {
    throw new HttpError(422, "future_date", "Intake cannot be logged for a future day.", {
      fields: { localDate: "Must not be after today." },
    });
  }
}

/**
 * Whether `quantity` is the grams of the estimated portion `servingId` of food `foodId` (FOOD-14). The
 * candidate only decides 「約」: one that is not that food's (deleted before an offline add was sent, another
 * food's, another user's) is no estimate, never an error, so the log goes through and the answer says nothing
 * about the id. Its row is read `FOR SHARE` like the food, so the mark matches the candidate as committed.
 * A candidate of the user's own, or an amount changed after choosing one, is no estimate.
 */
async function isEstimatedPortion(db: Executor, foodId: string, servingId: string | undefined, quantity: number): Promise<boolean> {
  if (servingId === undefined) return false;
  const [serving] = await db
    .select({ quantity: foodServings.quantity, provenance: foodServings.provenance })
    .from(foodServings)
    .where(and(eq(foodServings.id, servingId), eq(foodServings.foodId, foodId)))
    .for("share");
  if (!serving) return false;
  return serving.provenance === "estimate" && serving.quantity === quantity;
}

/**
 * Whether `ownerId` has any food entry (MOTION-3: an add is the first record of its kind when none exists before
 * it, on every create path). Read in the create's own transaction, without a per-owner lock: two creates whose
 * transactions overlap can both see none, so both can answer `firstOfKind: true` (the weaker rule).
 */
export async function hasFoodEntries(db: Executor, ownerId: string): Promise<boolean> {
  const [row] = await db.execute<{ found: boolean }>(sql`SELECT EXISTS (${db.select({ one: sql`1` }).from(foodEntries).where(eq(foodEntries.ownerId, ownerId))}) AS found`);
  return row?.found === true;
}

/**
 * Logs `quantity` of food `foodId` to `ownerId`'s meal (spec 7.4).
 *
 * The food must be a common one or the owner's own (archived included);
 * another owner's or an unknown id is the same 404. The food row is read
 * `FOR SHARE`, so a concurrent edit of it either commits first (and is the
 * snapshot) or waits until this entry is in (lessons). The name, unit, per-100
 * basis, the nutrients for the quantity and their sources are copied onto the entry, and
 * whether its values are an estimate (a recipe dish's, FOOD-16).
 */
export async function createFoodEntry(db: Executor, ownerId: string, values: CreateEntry): Promise<FoodEntry> {
  await refuseFuture(db, ownerId, values.localDate);
  const [food] = await db
    .select()
    .from(foods)
    .where(and(eq(foods.id, values.foodId), or(isNull(foods.ownerId), eq(foods.ownerId, ownerId))))
    .for("share");
  if (!food) throw notFound();
  const portionEstimate = await isEstimatedPortion(db, food.id, values.servingId, values.quantity);

  const basis: Nutrients = {
    calories: food.calories,
    proteinG: food.proteinG,
    fatG: food.fatG,
    carbG: food.carbG,
    sugarG: food.sugarG,
    fiberG: food.fiberG,
    saltG: food.saltG,
  };
  const [row] = await db
    .insert(foodEntries)
    .values({
      ownerId,
      localDate: values.localDate,
      meal: values.meal,
      foodId: food.id,
      nameSnapshot: food.name,
      nameEnSnapshot: food.nameEn,
      unitSnapshot: food.baseUnit,
      quantity: values.quantity,
      ...scaleNutrients(basis, values.quantity),
      ...basisColumns(basis),
      // Scaling keeps where a value came from (FOOD-15).
      ...sourceColumnsOf(food),
      portionEstimate,
      // A recipe dish's values are Steadum's estimate (FOOD-16): the day screen shows 「目安」 from this snapshot.
      estimateSnapshot: food.origin === "recipe",
      // Entries logged in one transaction (a menu expansion) keep their order.
      createdAt: sql`clock_timestamp()`,
      updatedAt: sql`clock_timestamp()`,
    })
    .returning();
  if (!row) throw new Error("food entry insert returned nothing");
  return present(row);
}

function owned(ownerId: string, id: string) {
  return and(eq(foodEntries.id, id), eq(foodEntries.ownerId, ownerId))!;
}

async function readOwned(db: Executor, ownerId: string, id: string): Promise<EntryRow | undefined> {
  const [row] = await db.select().from(foodEntries).where(owned(ownerId, id));
  return row;
}

/**
 * Corrects `ownerId`'s entry `id`: its day, meal and/or quantity. A new
 * quantity is recalculated from the entry's stored basis, so a food edited or
 * archived since keeps the values of logging time (spec 7.4). `version` is in
 * the UPDATE's WHERE; a stale one is 409 `version_conflict`. A version-only
 * body writes nothing and does not bump the version.
 */
export async function updateFoodEntry(db: Executor, ownerId: string, id: string, changes: UpdateEntry): Promise<FoodEntry> {
  const { version, servingId, ...values } = changes;
  const stored = await readOwned(db, ownerId, id);
  if (!stored) throw notFound();
  // Resending the stored day is no change, even when a time zone change made it the future.
  if (values.localDate !== undefined && values.localDate !== stored.localDate) {
    await refuseFuture(db, ownerId, values.localDate);
  }

  if (Object.values(values).every((value) => value === undefined)) {
    if (stored.version !== version) throw versionConflict(present(stored));
    return present(stored);
  }

  // The basis never changes after logging, so the row read above is a safe source for it.
  const nutrients = values.quantity === undefined ? {} : scaleNutrients(basisOf(stored), values.quantity);
  // A new amount is marked only when it is an estimated portion's grams again (FOOD-14); a correction that
  // keeps the amount keeps the mark.
  let portion: { portionEstimate?: boolean } = {};
  if (values.quantity !== undefined) {
    portion = { portionEstimate: stored.foodId === null ? false : await isEstimatedPortion(db, stored.foodId, servingId, values.quantity) };
  }
  const row = await updateVersioned({
    update: async () => {
      const [updated] = await db
        .update(foodEntries)
        .set({ ...values, ...nutrients, ...portion, version: sql`${foodEntries.version} + 1`, updatedAt: sql`now()` })
        .where(and(owned(ownerId, id), eq(foodEntries.version, version)))
        .returning();
      return updated;
    },
    load: () => readOwned(db, ownerId, id),
    represent: present,
  });
  return present(row);
}

/**
 * Deletes `ownerId`'s entry `id` at `version` (the one the user confirmed).
 * The version is in the DELETE's WHERE: another owner's or an unknown id is a
 * 404, a stale version a 409 `version_conflict` carrying the current entry.
 */
export async function deleteFoodEntry(db: Executor, ownerId: string, id: string, version: number): Promise<void> {
  const deleted = await db
    .delete(foodEntries)
    .where(and(owned(ownerId, id), eq(foodEntries.version, version)))
    .returning({ id: foodEntries.id });
  if (deleted.length > 0) return;
  const current = await readOwned(db, ownerId, id);
  if (!current) throw notFound();
  throw versionConflict(present(current));
}

/**
 * `ownerId`'s day `date` (spec 7.7): every meal slot in order with its entries
 * (in logging order) and totals, the day's totals, and the target in force
 * that day. Totals add only known values and say whether any was missing.
 */
export async function getFoodDay(db: Executor, ownerId: string, date: string): Promise<FoodDay> {
  const rows = await db
    .select()
    .from(foodEntries)
    .where(and(eq(foodEntries.ownerId, ownerId), eq(foodEntries.localDate, date)))
    .orderBy(asc(foodEntries.createdAt), asc(foodEntries.id));
  const entries = rows.map(present);
  return {
    date,
    meals: MEALS.map((meal) => {
      const inMeal = entries.filter((entry) => entry.meal === meal);
      return { meal, entries: inMeal, totals: sumNutrients(inMeal) };
    }),
    totals: sumNutrients(entries),
    target: await getTargetForDate(db, ownerId, date),
  };
}
