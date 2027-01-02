import { createHash } from "node:crypto";

import { and, eq, getTableColumns, getTableName, isNotNull, isNull, notInArray, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";

import * as schema from "./schema";
import { normalizeSearch, searchParts, spellSearch } from "@/shared/search";

import { dishComponents, exercises, foodSearchTerms, foodServings, foodSources, foods } from "./schema";
import { NUTRIENT_SOURCE_KEYS, nutrientSources } from "./tables/meals";
import type { FoodSearchTermKind, NutrientSource } from "./tables/enums";
import { catalogExercises } from "./seed-data/exercises";
import { dishesData, dishNutrients, type Dish, type DishContext, type Dishes } from "./seed-data/dishes";
import { catalogFoods, type CatalogFood, type CatalogNutrients } from "./seed-data/foods";
import { mextData, type MextData, type MextFood } from "./seed-data/mext";
import { mextNames, type MextName, type MextNames } from "./seed-data/mext-names";
import { mextPortions, type MextPortions } from "./seed-data/mext-portions";
import { aliasTerms, officialSearchText, speciesNameApplies } from "./seed-data/search-terms";
import { TYPICAL_TERMS } from "./seed-data/typical-terms";
import { MEXT_TWINS } from "./seed-data/twins";

/** Fixed namespace for Steadum catalog ids (a random v4 UUID, chosen once; never change it). */
export const CATALOG_UUID_NAMESPACE = "6f1c2b8e-4d5a-4e3b-9c7d-2a8f0e1b3c4d";

/** RFC 9562 UUIDv5 (SHA-1, name-based) of `name` in `namespace`. */
export function uuidV5(name: string, namespace: string = CATALOG_UUID_NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
  if (ns.length !== 16) throw new Error(`invalid namespace UUID: ${namespace}`);
  const bytes = createHash("sha1").update(ns).update(name, "utf8").digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 9562 variant
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * A stable id for a catalog row, derived from its slug, so every environment
 * gets the same ids and a re-run targets the same rows.
 */
export function catalogId(namespace: string, slug: string): string {
  return uuidV5(`${namespace}:${slug}`);
}

/**
 * The ON CONFLICT DO UPDATE part of an upsert: `SET col = excluded.col` for
 * the given columns, only where one of them differs, so a re-run over
 * unchanged data rewrites no row.
 */
function upsertSet<T extends PgTable>(
  table: T,
  keys: (keyof T["_"]["columns"] & string)[],
): { set: Record<string, SQL>; setWhere: SQL } {
  const columns = getTableColumns(table);
  const names = keys.map((key) => `"${columns[key]!.name}"`);
  const current = names.map((name) => `"${getTableName(table)}".${name}`).join(", ");
  const incoming = names.map((name) => `excluded.${name}`).join(", ");
  return {
    set: Object.fromEntries(keys.map((key, index) => [key, sql.raw(`excluded.${names[index]}`)])),
    setWhere: sql.raw(`ROW(${current}) IS DISTINCT FROM ROW(${incoming})`),
  };
}

/** Rows per INSERT, well under Postgres' 65,535 bind parameters for the widest table (foods). */
const INSERT_CHUNK = 500;

function chunks<T>(rows: T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) result.push(rows.slice(start, start + INSERT_CHUNK));
  return result;
}

/**
 * What the seed writes besides the hand-written catalogs: the MEXT tables (FOOD-11), their display names
 * (FOOD-13) and natural portions (FOOD-14), and the recipe dishes made of them (FOOD-16).
 */
export type SeedData = { mext: MextData; names: MextNames; portions: MextPortions; dishes: Dishes };

export const defaultSeedData: SeedData = { mext: mextData, names: mextNames, portions: mextPortions, dishes: dishesData };

export function catalogExerciseRows(): (typeof exercises.$inferInsert)[] {
  return catalogExercises.map((exercise) => ({
    id: catalogId("exercise", exercise.slug),
    ownerId: null,
    catalogSlug: exercise.slug,
    name: exercise.name,
    category: exercise.category,
    muscleTags: exercise.muscleTags,
    equipment: exercise.equipment,
    recordMode: exercise.recordMode,
    sideMultiplier: exercise.sideMultiplier,
  }));
}

/** The cited edition the table foods come from (DESIGN-8 3.7). */
export function foodSourceRow(data: SeedData = defaultSeedData): typeof foodSources.$inferInsert {
  const { source } = data.mext;
  return {
    id: catalogId("food-source", source.slug),
    slug: source.slug,
    kind: source.kind,
    titleJa: source.titleJa,
    titleEn: source.titleEn,
    edition: source.edition,
    url: source.url,
    retrievedOn: source.retrievedOn,
  };
}

/** The slug of a table food that is not a seed twin (DESIGN-8 3.1). */
export const mextSlug = (ref: string) => `mext-${ref}`;

/** Each table food's display names by 食品番号 (FOOD-13); a table food without one stops the seed. */
function namesByRef(data: SeedData): (ref: string) => MextName {
  const byRef = new Map(data.names.foods.map((entry) => [entry.ref, entry]));
  return (ref) => {
    const entry = byRef.get(ref);
    if (!entry) throw new Error(`MEXT 食品番号 ${ref} has no display name in mext-2023.names.json`);
    return entry;
  };
}

/** Each value's source: the table's own values `table`, sugar (carbohydrate − fibre) `derived`. */
function tableSources(nutrients: CatalogNutrients) {
  const { sugarG, ...read } = nutrients;
  return { ...nutrientSources(read, "table"), ...nutrientSources({ sugarG }, "derived" satisfies NutrientSource) };
}

function tableColumns(food: MextFood, sourceId: string) {
  return {
    ...food.nutrients,
    origin: "table" as const,
    sourceId,
    sourceRef: food.ref,
    officialName: food.officialName,
    ...tableSources(food.nutrients),
  };
}

function typicalColumns(food: CatalogFood) {
  return {
    ...food.nutrients,
    // The first seed's typical label values (B-002), for seed foods without a table twin.
    origin: "typical" as const,
    sourceId: null,
    sourceRef: null,
    officialName: null,
    ...nutrientSources(food.nutrients, "typical"),
  };
}

/** The 76 hand-written seed foods as the first seed stored them: typical label values (B-002). */
export function typicalCatalogFoodRows(): (typeof foods.$inferInsert)[] {
  return catalogFoods.map((food) => ({
    id: catalogId("food", food.slug),
    ownerId: null,
    catalogSlug: food.slug,
    name: food.name,
    nameEn: food.nameEn,
    searchKey: normalizeSearch(food.name),
    kind: food.kind,
    baseUnit: food.baseUnit,
    ...typicalColumns(food),
  }));
}

/**
 * The common food catalog (DESIGN-8 3.1): the seed foods, each twin updated
 * in place from its table row (same slug and id; the seed's names, kind and
 * portions), then every other table food as `mext-<食品番号>`.
 */
export function catalogFoodRows(data: SeedData = defaultSeedData): (typeof foods.$inferInsert)[] {
  const base = tableCatalogFoodRows(data);
  return [...base, ...dishFoodRows(data, base)];
}

/** The seed foods and the table foods: everything but the recipe dishes, which are made of them. */
function tableCatalogFoodRows(data: SeedData): (typeof foods.$inferInsert)[] {
  const byRef = new Map(data.mext.foods.map((food) => [food.ref, food]));
  const sourceId = foodSourceRow(data).id!;
  const twinRefs = new Set<string>();
  const seeded = catalogFoods.map((food) => {
    const ref = MEXT_TWINS[food.slug];
    const twin = ref === undefined ? undefined : byRef.get(ref);
    if (ref !== undefined && !twin) throw new Error(`seed twin ${food.slug}: 食品番号 ${ref} is not in the MEXT data`);
    if (twin && food.baseUnit !== "g") throw new Error(`seed twin ${food.slug}: the tables are per 100 g, the food is per 100 ${food.baseUnit}`);
    if (ref !== undefined) twinRefs.add(ref);
    return {
      id: catalogId("food", food.slug),
      ownerId: null,
      catalogSlug: food.slug,
      name: food.name,
      nameEn: food.nameEn,
      searchKey: normalizeSearch(food.name),
      kind: food.kind,
      baseUnit: food.baseUnit,
      ...(twin ? tableColumns(twin, sourceId) : typicalColumns(food)),
    };
  });
  const unknownTwin = Object.keys(MEXT_TWINS).find((slug) => !catalogFoods.some((food) => food.slug === slug));
  if (unknownTwin) throw new Error(`seed twin ${unknownTwin} is not a seed food`);
  const nameOf = namesByRef(data);
  const table = data.mext.foods
    .filter((food) => !twinRefs.has(food.ref))
    .map((food) => {
      const { name, nameEn } = nameOf(food.ref);
      return {
        id: catalogId("food", mextSlug(food.ref)),
        ownerId: null,
        catalogSlug: mextSlug(food.ref),
        name,
        nameEn,
        searchKey: normalizeSearch(name),
        // Group 18 (調理済み流通食品類) holds prepared, distributed dishes; every other group is an ingredient.
        kind: food.group === "18" ? ("product" as const) : ("ingredient" as const),
        baseUnit: "g" as const,
        ...tableColumns(food, sourceId),
      };
    });
  return [...seeded, ...table];
}

/**
 * Each dish's components as catalog rows (FOOD-16); a component that is no table food of the catalog (unknown,
 * typical, another dish) stops the seed before anything is written.
 */
function dishComponentFoods(dish: Dish, bySlug: ReadonlyMap<string, typeof foods.$inferInsert>) {
  return dish.components.map((component) => {
    const food = bySlug.get(component.food);
    if (!food) throw new Error(`dishes.json: ${dish.slug} names ${component.food}, which is not a catalog food`);
    if (food.origin !== "table") throw new Error(`dishes.json: ${dish.slug} names ${component.food}, which is not a table food (${food.origin})`);
    return { food, grams: component.grams };
  });
}

const nutrientsOf = (row: typeof foods.$inferInsert): CatalogNutrients => ({
  calories: row.calories ?? null,
  proteinG: row.proteinG ?? null,
  fatG: row.fatG ?? null,
  carbG: row.carbG ?? null,
  sugarG: row.sugarG ?? null,
  fiberG: row.fiberG ?? null,
  saltG: row.saltG ?? null,
});

/**
 * The recipe dishes as common foods (DESIGN-8 3.2, FOOD-16): `origin = 'recipe'`, their per-100 g values
 * computed from the rows of their components (`dishNutrients`), so each seed run recomputes them from the
 * tables it writes, every value's source `recipe` (a value a component lacks is missing, with no source).
 * Prepared dishes, like the tables' group 18: kind `product`.
 */
function dishFoodRows(data: SeedData, base: readonly (typeof foods.$inferInsert)[]): (typeof foods.$inferInsert)[] {
  const bySlug = new Map(base.map((row) => [row.catalogSlug!, row]));
  return data.dishes.dishes.map((dish) => {
    const values = dishNutrients(
      dishComponentFoods(dish, bySlug).map(({ food, grams }) => ({ nutrients: nutrientsOf(food), grams })),
      dish.grams,
    );
    return {
      id: catalogId("food", dish.slug),
      ownerId: null,
      catalogSlug: dish.slug,
      name: dish.name,
      nameEn: dish.nameEn,
      searchKey: normalizeSearch(dish.name),
      kind: "product" as const,
      baseUnit: "g" as const,
      ...values,
      origin: "recipe" as const,
      sourceId: null,
      sourceRef: null,
      officialName: null,
      ...nutrientSources(values, "recipe"),
    };
  });
}

/** The rows of `dish_components` (FOOD-16): each dish's components in order, by the components' catalog ids. */
export function catalogDishComponentRows(data: SeedData = defaultSeedData): (typeof dishComponents.$inferInsert)[] {
  const bySlug = new Map(tableCatalogFoodRows(data).map((row) => [row.catalogSlug!, row]));
  return data.dishes.dishes.flatMap((dish) =>
    dishComponentFoods(dish, bySlug).map(({ food, grams }, position) => ({ dishFoodId: catalogId("food", dish.slug), foodId: food.id!, grams, position })),
  );
}

/** What a dish is checked against (validate-dishes): the seed and table foods with their origins and names. */
export function seedDishContext(data: SeedData = defaultSeedData): DishContext {
  const base = tableCatalogFoodRows(data);
  return {
    foods: new Map(base.map((row) => [row.catalogSlug!, { origin: row.origin }])),
    otherNames: base.map((row) => ({ name: row.name, nameEn: row.nameEn! })),
  };
}

/** The id of dish `slug`'s portion `label` (FOOD-16), keyed by the label like a table food's portion. */
export function dishServingId(slug: string, label: string): string {
  return catalogId("food-serving", `${slug}:${label}`);
}

/**
 * What each common food is found by (DESIGN-8 3.5): its name, English name,
 * the table's name, the drafted reading and everyday aliases (FOOD-13), the
 * names in its 別名 (`aliasTerms`, without a species' 和名 on its products),
 * the drafted English aliases, and a typical food's everyday words
 * (`TYPICAL_TERMS`), each once per normalized form; the first kind in that
 * order names a shared form.
 */
export function catalogSearchTermRows(data: SeedData = defaultSeedData): (typeof foodSearchTerms.$inferInsert)[] {
  const byRef = new Map(data.mext.foods.map((food) => [food.ref, food]));
  const nameOf = namesByRef(data);
  const dishBySlug = new Map(data.dishes.dishes.map((dish) => [dish.slug, dish]));
  return catalogFoodRows(data).flatMap((row) => {
    const table = row.sourceRef ? byRef.get(row.sourceRef) : undefined;
    // A dish's reading and aliases are drafted with its recipe (FOOD-16).
    const drafted = row.sourceRef ? nameOf(row.sourceRef) : row.origin === "recipe" ? dishBySlug.get(row.catalogSlug!) : undefined;
    const typical = row.origin === "typical" ? TYPICAL_TERMS[row.catalogSlug!] : undefined;
    const each = (kind: FoodSearchTermKind, terms: readonly string[] = []) => terms.map((term): [FoodSearchTermKind, string] => [kind, term]);
    const candidates: [FoodSearchTermKind, string | null | undefined][] = [
      ["name", row.name],
      ["en", row.nameEn],
      // Searched without its group headers (`officialSearchText`), stored as the table has it.
      ["official", row.officialName],
      ["reading", drafted?.reading],
      ...each("alias", drafted?.aliases),
      ...each(
        "official_alias",
        (table?.aliases ?? []).filter((alias) => speciesNameApplies(alias, table!.officialName, row.name)).flatMap(aliasTerms),
      ),
      ...each("en", drafted?.aliasesEn),
      ...each("alias", typical?.aliases),
      ...each("en", typical?.aliasesEn),
    ];
    const seen = new Set<string>();
    const terms: (typeof foodSearchTerms.$inferInsert)[] = [];
    for (const [kind, term] of candidates) {
      if (!term) continue;
      const searched = kind === "official" ? officialSearchText(term) : term;
      const normalized = normalizeSearch(searched);
      if (normalized === "" || seen.has(normalized)) continue;
      seen.add(normalized);
      // Only the drafted names match by their words (FOOD-19); the table's names and readings match any substring.
      const { parts, inner } = kind === "name" || kind === "alias" || kind === "en" ? searchParts(term) : { parts: "", inner: "" };
      terms.push({ foodId: row.id!, term: term.trim(), normalized, spelled: spellSearch(searched), parts, inner, kind });
    }
    return terms;
  });
}

/** The hand-written seed foods' own conversion candidates (B-002), as every seed has written them. */
export function typicalCatalogServingRows(): (typeof foodServings.$inferInsert)[] {
  return catalogFoods.flatMap((food) =>
    food.servings.map((serving, position) => ({
      id: catalogId("food-serving", `${food.slug}:${position}`),
      ownerId: null,
      foodId: catalogId("food", food.slug),
      kind: serving.kind,
      label: serving.label,
      labelEn: serving.labelEn,
      quantity: serving.quantity,
      position,
      provenance: "estimate" as const,
    })),
  );
}

/**
 * The id of table food `ref`'s natural portion `label` (FOOD-14): keyed by the label, not the position, so
 * reordering or dropping one portion keeps the others' ids (labels are unique per food, validateMextPortions).
 */
export function portionServingId(ref: string, label: string): string {
  return catalogId("food-serving", `${mextSlug(ref)}:${label}`);
}

/**
 * The common foods' conversion candidates, every one an estimate (DESIGN-8 3.4): the seed foods' own (a twin
 * keeps them), then the drafted natural portions of the other table foods (FOOD-14), each with an id derived
 * from its food's slug and label (portionServingId). A portion for a 食品番号 the tables lack, or for a twin, stops the seed.
 */
export function catalogServingRows(data: SeedData = defaultSeedData): (typeof foodServings.$inferInsert)[] {
  const seeded = typicalCatalogServingRows();
  const refs = new Set(data.mext.foods.map((food) => food.ref));
  const twins = new Set(Object.values(MEXT_TWINS));
  const table = data.portions.foods.flatMap((entry) => {
    if (!refs.has(entry.ref)) throw new Error(`mext-2023.portions.json: 食品番号 ${entry.ref} is not in the MEXT data`);
    if (twins.has(entry.ref)) throw new Error(`mext-2023.portions.json: 食品番号 ${entry.ref} is a seed twin, which keeps the seed's portions`);
    const slug = mextSlug(entry.ref);
    return entry.portions.map((portion, position) => ({
      id: portionServingId(entry.ref, portion.label),
      ownerId: null,
      foodId: catalogId("food", slug),
      kind: portion.kind,
      label: portion.label,
      labelEn: portion.labelEn,
      quantity: portion.grams,
      position,
      provenance: "estimate" as const,
    }));
  });
  // A dish's one natural portion, an estimate like every common candidate (FOOD-16).
  const dishes = data.dishes.dishes.map((dish) => ({
    id: dishServingId(dish.slug, dish.portion.label),
    ownerId: null,
    foodId: catalogId("food", dish.slug),
    kind: "serving" as const,
    label: dish.portion.label,
    labelEn: dish.portion.labelEn,
    quantity: dish.grams,
    position: 0,
    provenance: "estimate" as const,
  }));
  return [...seeded, ...table, ...dishes];
}

type SeedTx = Parameters<Parameters<ReturnType<typeof drizzle<typeof schema>>["transaction"]>[0]>[0];

/** Upserts the dishes' components and deletes the ones the data no longer gives (FOOD-16). */
async function seedDishComponents(tx: SeedTx, rows: (typeof dishComponents.$inferInsert)[]): Promise<void> {
  const keep = rows.map((row) => `${row.dishFoodId} ${row.position}`);
  await tx.delete(dishComponents).where(sql`(${dishComponents.dishFoodId}::text || ' ' || ${dishComponents.position}::text) <> ALL(${sql.param(keep)}::text[])`);
  for (const chunk of chunks(rows)) {
    await tx
      .insert(dishComponents)
      .values(chunk)
      .onConflictDoUpdate({ target: [dishComponents.dishFoodId, dishComponents.position], ...upsertSet(dishComponents, ["foodId", "grams"]) });
  }
}

/** Upserts the common foods' terms and deletes the ones the data no longer gives (FOOD-12). */
async function seedSearchTerms(tx: SeedTx, rows: (typeof foodSearchTerms.$inferInsert)[]): Promise<void> {
  for (const chunk of chunks(rows)) {
    await tx
      .insert(foodSearchTerms)
      .values(chunk)
      .onConflictDoUpdate({ target: [foodSearchTerms.foodId, foodSearchTerms.normalized], ...upsertSet(foodSearchTerms, ["term", "spelled", "parts", "inner", "kind"]) });
  }
  const keep = rows.map((row) => `${row.foodId} ${row.normalized}`);
  // One array parameter, not one per term (about 4,000 of them).
  await tx.delete(foodSearchTerms).where(sql`(${foodSearchTerms.foodId}::text || ' ' || ${foodSearchTerms.normalized}) <> ALL(${sql.param(keep)}::text[])`);
}

/**
 * Rewrites an own food's `search_key` that is not `normalizeSearch(name)`:
 * the migration's SQL backfill only approximates it, and a later change of
 * the normalization makes stored keys stale. Names and versions are untouched.
 */
async function refreshOwnSearchKeys(tx: SeedTx): Promise<void> {
  const own = await tx.select({ id: foods.id, name: foods.name, searchKey: foods.searchKey }).from(foods).where(isNotNull(foods.ownerId));
  for (const row of own) {
    const searchKey = normalizeSearch(row.name);
    if (row.searchKey !== searchKey) await tx.update(foods).set({ searchKey }).where(eq(foods.id, row.id));
  }
}

/**
 * Seeds the shared reference data (common exercises and foods, and the
 * food sources they cite) into `url`.
 *
 * Idempotent: it runs on every `make up`, every container start and on every
 * per-run test database (tests/support/test-database.ts). Rows are upserted
 * by their slug-derived id and rewritten only when a value differs, so a
 * re-run is a no-op and an edited seed value updates the catalog row in
 * place. A common food no longer in the data is archived, never deleted, and
 * comes back if it returns. Past records are unaffected because they hold
 * snapshots.
 */
export async function runSeed(url: string, data: SeedData = defaultSeedData): Promise<void> {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  const db = drizzle(client, { schema });
  const foodRows = catalogFoodRows(data);
  try {
    await db.transaction(async (tx) => {
      await tx
        .insert(exercises)
        .values(catalogExerciseRows())
        .onConflictDoUpdate({
          target: exercises.id,
          ...upsertSet(exercises, ["name", "category", "muscleTags", "equipment", "recordMode", "sideMultiplier"]),
        });
      await tx
        .insert(foodSources)
        .values(foodSourceRow(data))
        .onConflictDoUpdate({
          target: foodSources.id,
          ...upsertSet(foodSources, ["slug", "kind", "titleJa", "titleEn", "edition", "url", "retrievedOn"]),
        });
      for (const rows of chunks(foodRows)) {
        await tx
          .insert(foods)
          .values(rows.map((row) => ({ ...row, archivedAt: null })))
          .onConflictDoUpdate({
            target: foods.id,
            ...upsertSet(foods, [
              "name",
              "nameEn",
              "searchKey",
              "kind",
              "baseUnit",
              "calories",
              "proteinG",
              "fatG",
              "carbG",
              "sugarG",
              "fiberG",
              "saltG",
              "origin",
              "sourceId",
              "sourceRef",
              "officialName",
              ...Object.values(NUTRIENT_SOURCE_KEYS),
              "archivedAt",
            ]),
          });
      }
      // A common food the data no longer has (a new edition dropped it) is archived: entries and menus keep it.
      await tx
        .update(foods)
        .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
        .where(
          and(
            isNull(foods.ownerId),
            isNull(foods.archivedAt),
            notInArray(
              foods.catalogSlug,
              foodRows.map((row) => row.catalogSlug!),
            ),
          ),
        );
      const servingRows = catalogServingRows(data);
      // A common candidate the data no longer gives (a portion removed in review) goes: no entry or menu
      // refers to a candidate (an entry keeps only its grams). One array parameter, not one per row.
      await tx.delete(foodServings).where(and(isNull(foodServings.ownerId), sql`${foodServings.id} <> ALL(${sql.param(servingRows.map((row) => row.id))}::uuid[])`));
      for (const rows of chunks(servingRows)) {
        await tx
          .insert(foodServings)
          .values(rows)
          .onConflictDoUpdate({
            target: foodServings.id,
            ...upsertSet(foodServings, ["kind", "label", "labelEn", "quantity", "provenance"]),
          });
      }
      await seedDishComponents(tx, catalogDishComponentRows(data));
      await seedSearchTerms(tx, catalogSearchTermRows(data));
      await refreshOwnSearchKeys(tx);
    });
    // Fresh planner statistics for the tables just written: without them a new database (every
    // container's first start, every test run) estimates one food and the catalog search (a join of
    // the foods with ~13,000 terms) runs as a nested loop, ~10× slower (FOOD-13).
    await client`ANALYZE foods, food_search_terms, food_servings, food_sources, dish_components`;
  } finally {
    await client.end();
  }
}
