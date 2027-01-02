import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/server/db/client";
import { dishComponents, foodEntries, foodSearchTerms, foods, foodServings } from "@/server/db/schema";
import { nutrientSources, sourcesOf } from "@/server/db/tables/meals";
import { HttpError, notFound, updateVersioned, versionConflict, type Transaction } from "@/server/http";
import { ownerToday } from "@/server/targets";
import { FOOD_LIST_LIMIT_MAX, SERVINGS_PER_FOOD_MAX, type DishComponent, type Food, type FoodServing } from "@/shared/foods";
import { ENGLISH_COMPOUNDS, normalizeSearch, searchPartsPatterns, spellSearch } from "@/shared/search";
import { addDays } from "@/shared/time";

import { gramLimitErrors, type CreateFood, type ListFoodsQuery, type ServingInput, type UpdateFood } from "./schema";

/** A handler's `tx`, or the database itself (scripts, tests). */
export type Executor = Database | Transaction;

type FoodRow = typeof foods.$inferSelect;
type ServingRow = typeof foodServings.$inferSelect;

/**
 * Positions are parked at `position + OFFSET` before being renumbered, so the
 * non-deferrable `food_serving_position_unique` never sees two rows on one
 * position mid-update (B-002).
 */
const PARK_OFFSET = 1_000_000;

/** A common food, or one of `ownerId`'s own: everything the owner may read. */
function visibleTo(ownerId: string): SQL {
  return or(isNull(foods.ownerId), eq(foods.ownerId, ownerId))!;
}

/** Only `ownerId`'s own food `id`: the common catalog is never writable. */
function ownedBy(ownerId: string, id: string): SQL {
  return and(eq(foods.id, id), eq(foods.ownerId, ownerId))!;
}

function presentServing(row: ServingRow): FoodServing {
  return { id: row.id, kind: row.kind, label: row.label, labelEn: row.labelEn, quantity: row.quantity, provenance: row.provenance };
}

/** `components` defaults to none: the writes here are of own foods, never recipe dishes. */
function present(row: FoodRow, servings: ServingRow[], components: DishComponent[] = []): Food {
  return {
    id: row.id,
    name: row.name,
    nameEn: row.nameEn,
    kind: row.kind,
    origin: row.origin,
    sources: sourcesOf(row),
    baseUnit: row.baseUnit,
    calories: row.calories,
    proteinG: row.proteinG,
    fatG: row.fatG,
    carbG: row.carbG,
    sugarG: row.sugarG,
    fiberG: row.fiberG,
    saltG: row.saltG,
    servings: servings.map(presentServing),
    components,
    common: row.ownerId === null,
    archived: row.archivedAt !== null,
    version: row.version,
  };
}

async function withServings(db: Executor, rows: FoodRow[]): Promise<Food[]> {
  if (rows.length === 0) return [];
  const servings = await db
    .select()
    .from(foodServings)
    .where(
      inArray(
        foodServings.foodId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(foodServings.position));
  const byFood = new Map<string, ServingRow[]>();
  for (const serving of servings) {
    const list = byFood.get(serving.foodId) ?? [];
    list.push(serving);
    byFood.set(serving.foodId, list);
  }
  const components = await componentsOf(db, rows);
  return rows.map((row) => present(row, byFood.get(row.id) ?? [], components.get(row.id) ?? []));
}

/** The components of the recipe dishes among `rows` (FOOD-16), by dish, in recipe order, with each component's name. */
async function componentsOf(db: Executor, rows: FoodRow[]): Promise<Map<string, DishComponent[]>> {
  const byDish = new Map<string, DishComponent[]>();
  const dishes = rows.filter((row) => row.origin === "recipe").map((row) => row.id);
  if (dishes.length === 0) return byDish;
  const found = await db
    .select({ dishFoodId: dishComponents.dishFoodId, foodId: dishComponents.foodId, name: foods.name, nameEn: foods.nameEn, grams: dishComponents.grams })
    .from(dishComponents)
    .innerJoin(foods, eq(foods.id, dishComponents.foodId))
    .where(inArray(dishComponents.dishFoodId, dishes))
    .orderBy(asc(dishComponents.dishFoodId), asc(dishComponents.position));
  for (const { dishFoodId, ...component } of found) {
    const list = byDish.get(dishFoodId) ?? [];
    list.push(component);
    byDish.set(dishFoodId, list);
  }
  return byDish;
}

/** Days of the owner's own use that lift a food in the list, today included (DESIGN-8 3.5). */
export const RECENT_USE_DAYS = 90;

/**
 * A common term's rank for the query (the caller keeps only terms whose `normalized` contains `q`), or NULL
 * when it is no match after all: first the terms that match as spelled, long-vowel marks kept (`spelled` vs
 * `qs`): exact 1, prefix 2, substring 3; then those that match only once the marks are gone: exact 4, prefix
 * 5, substring 6 (FOOD-13: 「カレー」 is no exact or prefix match of かれい).
 *
 * A substring of a drafted name (name, alias, English) counts only where a word of the term starts, inside a
 * word as its last part, or inside a kanji or katakana word (`parts`, `inner`: `searchParts`, FOOD-19): 「すし」 is not in 「うすしお」, 「tea」 not in 「steamed」. The table's own wording
 * (its official name and 別名) is there to be found by its start, after the drafted names: its prefix ranks
 * 3 (6 once the marks are gone), so 「ツナ」 lists the ツナ缶 before このしろ, whose 別名 is つなし (FOOD-19).
 * A substring inside the table's wording or the drafted reading ranks last, 7: 「ツナ」 inside 「こまつな」 is
 * no real match.
 */
function termRank(q: string, qs: string): SQL<number> {
  const t = foodSearchTerms;
  return sql<number>`CASE
    WHEN ${t.spelled} = ${qs} THEN 1
    WHEN ${t.kind} IN ('official', 'official_alias') THEN CASE
      WHEN starts_with(${t.spelled}, ${qs}) THEN 3 WHEN ${t.normalized} = ${q} THEN 4
      WHEN starts_with(${t.normalized}, ${q}) THEN 6 ELSE 7 END
    WHEN starts_with(${t.spelled}, ${qs}) THEN 2
    WHEN ${t.normalized} = ${q} THEN 4 WHEN starts_with(${t.normalized}, ${q}) THEN 5
    WHEN ${t.kind} = 'reading' THEN 7
    WHEN ${partsMatch(q)} THEN CASE WHEN strpos(${t.spelled}, ${qs}) > 0 THEN 3 ELSE 6 END
    END`;
}

/** Whether `q` matches a term at one of its `searchParts` places: one `strpos` per pattern (FOOD-19). */
function partsMatch(q: string): SQL {
  const t = foodSearchTerms;
  const patterns = searchPartsPatterns(q);
  const checks = patterns.parts.map((pattern) => sql`strpos(${t.parts}, ${pattern}) > 0`);
  if (patterns.inner !== null) checks.push(sql`strpos(${t.inner}, ${patterns.inner}) > 0`);
  return sql.join(checks, sql` OR `);
}

/**
 * The condition that keeps an English term from matching `q` only inside a compound whose first or last word
 * `q` is but which names another food (`ENGLISH_COMPOUNDS`, FOOD-19): 「egg」 in 「Eggplant, raw」. The
 * term still matches when `q` is found once those compounds are taken out (「egg and eggplant」).
 */
function outsideCompounds(q: string): SQL | undefined {
  const compounds = ENGLISH_COMPOUNDS[q];
  if (!compounds) return undefined;
  const t = foodSearchTerms;
  const rest = compounds.reduce<SQL>((text, compound) => sql`replace(${text}, ${compound}, '')`, sql`${t.normalized}`);
  return sql`(${t.kind} <> 'en' OR strpos(${rest}, ${q}) > 0)`;
}

/** 1 when `column` is the query, 2 when it starts with it, 3 when it only contains it (the caller filters on that). */
function matchRank(column: SQL | typeof foods.searchKey, q: string): SQL<number> {
  return sql<number>`CASE WHEN ${column} = ${q} THEN 1 WHEN starts_with(${column}, ${q}) THEN 2 ELSE 3 END`;
}

/**
 * The catalog as `ownerId` sees it, optionally narrowed by `q` (DESIGN-8 3.5, FOOD-12).
 *
 * `q` is normalized (`normalizeSearch`) and matched against the common
 * foods' terms (names in both languages, the table's name and 別名) and own
 * foods' `search_key`, so the UI language never limits what is found. A
 * text that normalizes to nothing (only marks) matches nothing.
 *
 * Order: own foods first; then the best match of any term (`termRank`: as
 * spelled exact, prefix, substring, then the same once long-vowel marks are
 * dropped, a reading's substring last); then the owner's entries of the food
 * in the last `RECENT_USE_DAYS` days of their calendar, most first; then the
 * typical (seed) foods; then the shorter name; then name and id. With no `q`: own foods, recent use, the typical
 * (everyday) foods, then the rest, each by name. Archived foods are left out unless
 * `includeArchived` (they stay readable by id).
 */
export async function listFoods(
  db: Executor,
  ownerId: string,
  query: ListFoodsQuery = {},
  now: Date = new Date(),
): Promise<{ items: Food[]; hasMore: boolean }> {
  const limit = query.limit ?? FOOD_LIST_LIMIT_MAX;
  const conditions: SQL[] = [visibleTo(ownerId)];
  if (query.includeArchived !== "true") conditions.push(isNull(foods.archivedAt));
  const text = query.q?.trim() ?? "";
  const q = normalizeSearch(text);
  if (text !== "" && q === "") return { items: [], hasMore: false };

  const since = addDays(await ownerToday(db, ownerId, now), 1 - RECENT_USE_DAYS);
  const uses = db
    .select({ foodId: foodEntries.foodId, count: sql<number>`count(*)`.as("use_count") })
    .from(foodEntries)
    .where(and(eq(foodEntries.ownerId, ownerId), gte(foodEntries.localDate, since), isNotNull(foodEntries.foodId)))
    .groupBy(foodEntries.foodId)
    .as("uses");
  const order: SQL[] = [desc(isNotNull(foods.ownerId))];

  let rows: FoodRow[];
  if (q === "") {
    rows = (
      await db
        .select({ food: foods })
        .from(foods)
        .leftJoin(uses, eq(uses.foodId, foods.id))
        .where(and(...conditions))
        // The everyday (typical) foods before the table's thousands, so the first page is not あおさ, あかがい, …
        .orderBy(...order, sql`coalesce(${uses.count}, 0) DESC`, sql`(${foods.origin} = 'typical') DESC`, asc(foods.name), asc(foods.id))
        .limit(limit + 1)
    ).map((row) => row.food);
  } else {
    // Common foods match through their terms (written by the seed), own foods through their key.
    const terms = db
      .select({ foodId: foodSearchTerms.foodId, rank: sql<number>`min(${termRank(q, spellSearch(text))})`.as("term_rank") })
      .from(foodSearchTerms)
      .where(and(sql`strpos(${foodSearchTerms.normalized}, ${q}) > 0`, outsideCompounds(q)))
      .groupBy(foodSearchTerms.foodId)
      .as("terms");
    const ownRank = sql`CASE WHEN ${foods.ownerId} IS NOT NULL AND strpos(${foods.searchKey}, ${q}) > 0 THEN ${matchRank(foods.searchKey, q)} END`;
    const rank = sql`coalesce(${terms.rank}, ${ownRank})`;
    rows = (
      await db
        .select({ food: foods })
        .from(foods)
        .leftJoin(terms, eq(terms.foodId, foods.id))
        .leftJoin(uses, eq(uses.foodId, foods.id))
        .where(and(...conditions, sql`${rank} IS NOT NULL`))
        // At an equal rank and use, the hand-written everyday (typical) foods before the table's (FOOD-13):
        // 「牛乳」 lists the seed's milk with its glass before the table's dairy rows.
        .orderBy(
          ...order,
          sql`${rank} ASC`,
          sql`coalesce(${uses.count}, 0) DESC`,
          sql`(${foods.origin} = 'typical') DESC`,
          sql`length(${foods.name}) ASC`,
          asc(foods.name),
          asc(foods.id),
        )
        .limit(limit + 1)
    ).map((row) => row.food);
  }
  // One row past the limit tells whether the result was cut off.
  return { items: await withServings(db, rows.slice(0, limit)), hasMore: rows.length > limit };
}

/** One food `ownerId` may read (common or own, archived included), or `null`. */
export async function getFood(db: Executor, ownerId: string, id: string): Promise<Food | null> {
  const [row] = await db
    .select()
    .from(foods)
    .where(and(eq(foods.id, id), visibleTo(ownerId)));
  return row ? (await withServings(db, [row]))[0]! : null;
}

async function readOwned(db: Executor, ownerId: string, id: string): Promise<Food | undefined> {
  const [row] = await db.select().from(foods).where(ownedBy(ownerId, id));
  return row && (await withServings(db, [row]))[0];
}

/**
 * Creates a food of `ownerId`'s own, with its conversion candidates in the
 * given order. The values are per 100 already (the schema converted a
 * per-serving basis, FOOD-17); a kept basis becomes the first candidate.
 */
export async function createFood(db: Executor, ownerId: string, values: CreateFood): Promise<Food> {
  const { servings: sent, basis, ...food } = values;
  const servings = basis?.asServing ? [{ kind: "serving" as const, label: basis.label, quantity: basis.quantity }, ...sent] : sent;
  const [row] = await db
    .insert(foods)
    // Every value the user gives is theirs (DESIGN-8 3.4); an omitted one has no value and no source.
    .values({ ownerId, ...food, searchKey: normalizeSearch(food.name), origin: "user", ...nutrientSources(food, "user") })
    .returning();
  if (!row) throw new Error("food insert returned nothing");
  const servingRows =
    servings.length === 0
      ? []
      : await db
          .insert(foodServings)
          .values(
            servings.map((serving, position) => ({
              ...serving,
              ownerId: row.ownerId,
              foodId: row.id,
              position,
              provenance: "user" as const,
            })),
          )
          .returning();
  return present(row, servingRows.sort((a, b) => a.position - b.position));
}

/**
 * Edits / archives / restores `ownerId`'s own food `id` (spec 7.1).
 *
 * - A common food, another owner's or an unknown id is a 404.
 * - `version` is in the UPDATE's WHERE; a stale one is 409 `version_conflict`.
 * - `baseUnit` cannot change (422 `base_unit_immutable`); gram nutrients are
 *   bounded by the stored unit.
 */
export async function updateFood(db: Executor, ownerId: string, id: string, changes: UpdateFood): Promise<Food> {
  const { version, archived, baseUnit, ...values } = changes;
  const owned = ownedBy(ownerId, id);
  // base_unit never changes once stored, so reading it without a lock is safe.
  const [stored] = await db.select({ baseUnit: foods.baseUnit }).from(foods).where(owned);
  if (!stored) throw notFound();
  if (baseUnit !== undefined && baseUnit !== stored.baseUnit) {
    throw new HttpError(422, "base_unit_immutable", "The base unit of a food cannot be changed.", {
      fields: { baseUnit: "Cannot change once the food has been created." },
    });
  }
  const tooMuch = gramLimitErrors(values, stored.baseUnit);
  if (Object.keys(tooMuch).length > 0) {
    throw new HttpError(422, "validation_failed", "The request has invalid fields.", { fields: tooMuch });
  }

  if (archived === undefined && Object.values(values).every((value) => value === undefined)) {
    // Nothing to change: answer the current food without bumping its version,
    // but still refuse a stale version like any other edit.
    const current = await readOwned(db, ownerId, id);
    if (!current) throw notFound();
    if (current.version !== version) throw versionConflict(current);
    return current;
  }

  const archivedAt = archived === undefined ? undefined : archived ? sql`COALESCE(${foods.archivedAt}, now())` : null;
  return updateVersioned({
    update: async () => {
      const [row] = await db
        .update(foods)
        .set({
          ...values,
          ...(values.name === undefined ? {} : { searchKey: normalizeSearch(values.name) }),
          // A changed value is the user's; a cleared one loses its source; an omitted one keeps both.
          ...nutrientSources(values, "user"),
          archivedAt,
          version: sql`${foods.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(and(owned, eq(foods.version, version)))
        .returning();
      return row && (await withServings(db, [row]))[0];
    },
    load: () => readOwned(db, ownerId, id),
    represent: (latest) => latest,
  });
}

/**
 * Locks `ownerId`'s own food `id` for a change of its candidates, or 404.
 * Every candidate change takes this lock first, so changes to one food's
 * candidates run one at a time (no position collisions, no stale reorder).
 */
async function lockOwnedFood(db: Executor, ownerId: string, id: string): Promise<FoodRow> {
  const [row] = await db.select().from(foods).where(ownedBy(ownerId, id)).for("update");
  if (!row) throw notFound();
  return row;
}

/** Marks the food changed after a candidate change; the version stays (B-020). */
async function touch(db: Executor, food: FoodRow): Promise<FoodRow> {
  const [row] = await db.update(foods).set({ updatedAt: sql`now()` }).where(eq(foods.id, food.id)).returning();
  return row ?? food;
}

async function servingsOf(db: Executor, foodId: string): Promise<ServingRow[]> {
  return db.select().from(foodServings).where(eq(foodServings.foodId, foodId)).orderBy(asc(foodServings.position));
}

/** Gives the food's candidates positions 0..n-1 in `orderedIds` order (two-step, see PARK_OFFSET). */
async function renumber(db: Executor, foodId: string, orderedIds: string[]): Promise<void> {
  if (orderedIds.length === 0) return;
  await db
    .update(foodServings)
    .set({ position: sql`${foodServings.position} + ${PARK_OFFSET}` })
    .where(eq(foodServings.foodId, foodId));
  for (const [position, servingId] of orderedIds.entries()) {
    await db
      .update(foodServings)
      .set({ position })
      .where(and(eq(foodServings.foodId, foodId), eq(foodServings.id, servingId)));
  }
}

/**
 * Appends a conversion candidate to `ownerId`'s own food `id` (spec 7.3).
 * The candidate's owner is copied from the food: the composite FK does not
 * check a NULL owner (B-002).
 */
export async function addServing(db: Executor, ownerId: string, id: string, serving: ServingInput): Promise<Food> {
  const food = await lockOwnedFood(db, ownerId, id);
  const current = await servingsOf(db, food.id);
  if (current.length >= SERVINGS_PER_FOOD_MAX) {
    throw new HttpError(422, "servings_limit", `A food holds at most ${SERVINGS_PER_FOOD_MAX} conversion candidates.`);
  }
  const position = current.reduce((max, row) => Math.max(max, row.position + 1), 0);
  await db.insert(foodServings).values({ ...serving, ownerId: food.ownerId, foodId: food.id, position, provenance: "user" });
  return present(await touch(db, food), await servingsOf(db, food.id));
}

/**
 * Reorders the candidates of `ownerId`'s own food `id`. `servingIds` must be
 * exactly the current candidates; otherwise (one was added or removed
 * meanwhile) it is a 409 `servings_changed` carrying the current food.
 */
export async function reorderServings(db: Executor, ownerId: string, id: string, servingIds: string[]): Promise<Food> {
  const food = await lockOwnedFood(db, ownerId, id);
  const current = await servingsOf(db, food.id);
  const currentIds = new Set(current.map((row) => row.id));
  if (servingIds.length !== currentIds.size || !servingIds.every((servingId) => currentIds.has(servingId))) {
    throw new HttpError(409, "servings_changed", "The conversion candidates were changed by another request.", {
      current: present(food, current),
    });
  }
  await renumber(db, food.id, servingIds);
  return present(await touch(db, food), await servingsOf(db, food.id));
}

/** Removes candidate `servingId` of `ownerId`'s own food `id` and closes the gap; 404 when it is not one. */
export async function deleteServing(db: Executor, ownerId: string, id: string, servingId: string): Promise<Food> {
  const food = await lockOwnedFood(db, ownerId, id);
  const deleted = await db
    .delete(foodServings)
    .where(and(eq(foodServings.id, servingId), eq(foodServings.foodId, food.id), eq(foodServings.ownerId, ownerId)))
    .returning({ id: foodServings.id });
  if (deleted.length === 0) throw notFound();
  await renumber(
    db,
    food.id,
    (await servingsOf(db, food.id)).map((row) => row.id),
  );
  return present(await touch(db, food), await servingsOf(db, food.id));
}
