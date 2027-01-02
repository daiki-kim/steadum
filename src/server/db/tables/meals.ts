import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
  type PgColumn,
} from "drizzle-orm/pg-core";

import { amount, createdAt, grams, id, kcal, oneOf, timestamptz, updatedAt, version } from "./columns";
import {
  BASE_UNITS,
  FOOD_KINDS,
  FOOD_ORIGINS,
  FOOD_SEARCH_TERM_KINDS,
  FOOD_SOURCE_KINDS,
  MEALS,
  NUTRIENT_SOURCES,
  SERVING_KINDS,
  SERVING_PROVENANCES,
  type Nutrient,
  type NutrientSource,
} from "./enums";
import { catalogOwnerId, ownerId } from "./users";

/** The seven nutrient columns (spec 7.2), all nullable: a missing value is NULL, never 0. */
function nutrientColumns(prefix = "") {
  return {
    calories: kcal(`${prefix}calories`),
    proteinG: grams(`${prefix}protein_g`),
    fatG: grams(`${prefix}fat_g`),
    carbG: grams(`${prefix}carb_g`),
    sugarG: grams(`${prefix}sugar_g`),
    fiberG: grams(`${prefix}fiber_g`),
    saltG: grams(`${prefix}salt_g`),
  };
}

type NutrientColumns = Record<keyof ReturnType<typeof nutrientColumns>, PgColumn>;

const NUTRIENT_SQL_NAMES: Record<keyof NutrientColumns, string> = {
  calories: "calories",
  proteinG: "protein",
  fatG: "fat",
  carbG: "carb",
  sugarG: "sugar",
  fiberG: "fiber",
  saltG: "salt",
};

function nonNegativeNutrientChecks(table: string, t: NutrientColumns) {
  return (Object.keys(NUTRIENT_SQL_NAMES) as (keyof NutrientColumns)[]).map((key) =>
    check(`${table}_${NUTRIENT_SQL_NAMES[key]}_non_negative`, sql`${t[key]} >= 0`),
  );
}

/** The source column beside each nutrient column of `foods` (DESIGN-8 3.8). */
export const NUTRIENT_SOURCE_KEYS = {
  calories: "caloriesSrc",
  proteinG: "proteinSrc",
  fatG: "fatSrc",
  carbG: "carbSrc",
  sugarG: "sugarSrc",
  fiberG: "fiberSrc",
  saltG: "saltSrc",
} as const satisfies Record<Nutrient, string>;

type NutrientSourceKey = (typeof NUTRIENT_SOURCE_KEYS)[Nutrient];

function nutrientSourceColumns() {
  const column = (name: string) => text(`${name}_src`, { enum: NUTRIENT_SOURCES });
  return {
    caloriesSrc: column("calories"),
    proteinSrc: column("protein"),
    fatSrc: column("fat"),
    carbSrc: column("carb"),
    sugarSrc: column("sugar"),
    fiberSrc: column("fiber"),
    saltSrc: column("salt"),
  } satisfies Record<NutrientSourceKey, unknown>;
}

/** A row's source columns as the API's per-nutrient `sources` (foods and entries alike). */
export function sourcesOf(row: Record<NutrientSourceKey, NutrientSource | null>): Record<Nutrient, NutrientSource | null> {
  return Object.fromEntries(Object.entries(NUTRIENT_SOURCE_KEYS).map(([nutrient, key]) => [nutrient, row[key]])) as Record<Nutrient, NutrientSource | null>;
}

/** The source columns copied from `row` (an entry's snapshot of its food's sources, FOOD-15). */
export function sourceColumnsOf(row: Record<NutrientSourceKey, NutrientSource | null>): Record<NutrientSourceKey, NutrientSource | null> {
  return Object.fromEntries(Object.values(NUTRIENT_SOURCE_KEYS).map((key) => [key, row[key]])) as Record<NutrientSourceKey, NutrientSource | null>;
}

/**
 * The source columns for the nutrient values in `values`: `source` beside
 * a value, NULL beside a missing one (`null`). A key left out (`undefined`)
 * is left out too, so a partial update keeps the stored pair.
 */
export function nutrientSources(
  values: Partial<Record<Nutrient, number | null | undefined>>,
  source: NutrientSource,
): Partial<Record<NutrientSourceKey, NutrientSource | null>> {
  const sources: Partial<Record<NutrientSourceKey, NutrientSource | null>> = {};
  for (const [nutrient, key] of Object.entries(NUTRIENT_SOURCE_KEYS) as [Nutrient, NutrientSourceKey][]) {
    const value = values[nutrient];
    if (value !== undefined) sources[key] = value === null ? null : source;
  }
  return sources;
}

/**
 * Per nutrient: the source is one of the known ones, a value has a source
 * and a missing value has none, and `user` marks own foods' values only.
 * Every side is written with IS NULL / IS NOT NULL, so a NULL can never make a
 * whole condition NULL (which a CHECK would let through).
 */
function nutrientSourceChecks(t: NutrientColumns & Record<NutrientSourceKey, PgColumn> & { ownerId: PgColumn }) {
  return (Object.keys(NUTRIENT_SQL_NAMES) as (keyof NutrientColumns)[]).flatMap((key) => {
    const name = NUTRIENT_SQL_NAMES[key];
    const src = t[NUTRIENT_SOURCE_KEYS[key]];
    return [
      check(`food_${name}_src_valid`, oneOf(src, NUTRIENT_SOURCES)),
      check(`food_${name}_src_pairs`, sql`(${t[key]} IS NULL) = (${src} IS NULL)`),
      check(`food_${name}_src_owner`, sql`${src} IS NULL OR (${src} = 'user') = (${t.ownerId} IS NOT NULL)`),
    ];
  });
}

/**
 * Per nutrient of an entry (FOOD-15): the source is one of the known ones and
 * never sits beside a missing value. An entry logged before FOOD-15 has no
 * sources at all (NULL = not recorded), so a value may lack one.
 */
function entrySourceChecks(t: NutrientColumns & Record<NutrientSourceKey, PgColumn>) {
  return (Object.keys(NUTRIENT_SQL_NAMES) as (keyof NutrientColumns)[]).flatMap((key) => {
    const name = NUTRIENT_SQL_NAMES[key];
    const src = t[NUTRIENT_SOURCE_KEYS[key]];
    return [
      check(`food_entry_${name}_src_valid`, oneOf(src, NUTRIENT_SOURCES)),
      check(`food_entry_${name}_src_has_value`, sql`${src} IS NULL OR ${t[key]} IS NOT NULL`),
    ];
  });
}

/**
 * Cited data sources of common foods (DESIGN-8 3.7), one row per edition;
 * written by the seed only. Table foods point to the edition they came from.
 */
export const foodSources = pgTable(
  "food_sources",
  {
    id: id(),
    slug: text("slug").notNull(),
    kind: text("kind", { enum: FOOD_SOURCE_KINDS }).notNull(),
    titleJa: text("title_ja").notNull(),
    titleEn: text("title_en").notNull(),
    edition: text("edition"),
    url: text("url"),
    retrievedOn: date("retrieved_on", { mode: "string" }),
  },
  (t) => [
    check("food_source_kind_valid", oneOf(t.kind, FOOD_SOURCE_KINDS)),
    unique("food_source_slug_unique").on(t.slug),
  ],
);

/**
 * Food catalog (spec 7.1–7.2). Nutrients are per 100 of `base_unit` (g or ml).
 * `owner_id IS NULL` rows are the shared catalog, identified by `catalog_slug`.
 */
export const foods = pgTable(
  "foods",
  {
    id: id(),
    ownerId: catalogOwnerId(),
    catalogSlug: text("catalog_slug"),
    name: text("name").notNull(),
    nameEn: text("name_en"),
    /** Catalog grouping; set on common foods only (NULL on a user's own food). */
    kind: text("kind", { enum: FOOD_KINDS }),
    baseUnit: text("base_unit", { enum: BASE_UNITS }).notNull(),
    ...nutrientColumns(),
    /** Where the food comes from (DESIGN-8 3.4); `user` on own foods only. */
    origin: text("origin", { enum: FOOD_ORIGINS }).notNull(),
    /** The edition a table food was imported from. B-002: no RESTRICT on catalog references. */
    sourceId: uuid("source_id").references(() => foodSources.id, { onDelete: "set null" }),
    /** A table food's food number in its edition (食品番号). */
    sourceRef: text("source_ref"),
    /** A table food's name as printed in the table; searchable, not shown as the name. */
    officialName: text("official_name"),
    /**
     * `normalizeSearch(name)` (src/shared/search.ts): what an own food is searched by. Written with the
     * name by the API and on common rows by the seed, which also rewrites any stale key (FOOD-12).
     */
    searchKey: text("search_key").notNull(),
    /** Where each nutrient value comes from; NULL exactly when the value is missing. */
    ...nutrientSourceColumns(),
    archivedAt: timestamptz("archived_at"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("food_base_unit_valid", oneOf(t.baseUnit, BASE_UNITS)),
    check("food_kind_valid", oneOf(t.kind, FOOD_KINDS)),
    check("food_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    check("food_catalog_slug_only_common", sql`(${t.ownerId} IS NULL) = (${t.catalogSlug} IS NOT NULL)`),
    check("food_kind_only_common", sql`(${t.ownerId} IS NULL) = (${t.kind} IS NOT NULL)`),
    check("food_common_requires_name_en", sql`${t.ownerId} IS NOT NULL OR ${t.nameEn} IS NOT NULL`),
    // Own foods need calories and PFC; sugar, fiber and salt stay optional (spec 7.2).
    check(
      "food_owned_requires_core_nutrients",
      sql`${t.ownerId} IS NULL OR (${t.calories} IS NOT NULL AND ${t.proteinG} IS NOT NULL AND ${t.fatG} IS NOT NULL AND ${t.carbG} IS NOT NULL)`,
    ),
    ...nonNegativeNutrientChecks("food", t),
    check("food_origin_valid", oneOf(t.origin, FOOD_ORIGINS)),
    check("food_origin_common_only", sql`(${t.origin} IN ('table', 'recipe', 'typical')) = (${t.ownerId} IS NULL)`),
    check(
      "food_table_requires_source",
      sql`(${t.origin} = 'table') = (${t.sourceRef} IS NOT NULL AND ${t.sourceId} IS NOT NULL)`,
    ),
    ...nutrientSourceChecks(t),
    uniqueIndex("food_catalog_slug_unique").on(t.catalogSlug).where(sql`${t.ownerId} IS NULL`),
    unique("food_id_owner_unique").on(t.id, t.ownerId),
    index("foods_owner_idx").on(t.ownerId),
  ],
);

/**
 * What a common food is found by (DESIGN-8 3.5, FOOD-12): its names, the
 * table's name and 別名, each stored as typed (`term`), normalized
 * (`normalizeSearch`) and as spelled (`spellSearch`). Written by the seed only; own foods are searched by
 * `foods.search_key` instead.
 */
export const foodSearchTerms = pgTable(
  "food_search_terms",
  {
    foodId: uuid("food_id")
      .notNull()
      .references(() => foods.id, { onDelete: "cascade" }),
    term: text("term").notNull(),
    normalized: text("normalized").notNull(),
    /**
     * `spellSearch(term)` (FOOD-13): the normalized form with its long-vowel marks kept. Matching uses
     * `normalized`; this only ranks a term that also matches as spelled first. The seed writes it ('' only
     * between the migration and the seed that runs right after it).
     */
    spelled: text("spelled").notNull().default(""),
    /**
     * `searchParts(term).parts` (FOOD-19): each word of a drafted name (name, alias, English) as
     * `|<word>/<rest>`, so a substring match starts at a word or runs past a word's end; with `inner`, the
     * kanji and katakana words a match may lie inside. Matched with plain `strpos`. '' for the table's
     * names and readings (they match any substring) and between the migration and the seed that runs after it.
     */
    parts: text("parts").notNull().default(""),
    inner: text("inner_words").notNull().default(""),
    kind: text("kind", { enum: FOOD_SEARCH_TERM_KINDS }).notNull(),
  },
  (t) => [
    primaryKey({ name: "food_search_term_pk", columns: [t.foodId, t.normalized] }),
    check("food_search_term_kind_valid", oneOf(t.kind, FOOD_SEARCH_TERM_KINDS)),
    check("food_search_term_normalized_not_blank", sql`length(${t.normalized}) > 0`),
  ],
);

/**
 * Conversion candidates (spec 7.3): package contents or one serving, in the
 * food's base unit. Owner mirrors the food's owner (NULL for catalog foods).
 */
export const foodServings = pgTable(
  "food_servings",
  {
    id: id(),
    ownerId: catalogOwnerId(),
    foodId: uuid("food_id")
      .notNull()
      .references(() => foods.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: SERVING_KINDS }).notNull(),
    label: text("label").notNull(),
    labelEn: text("label_en"),
    quantity: amount("quantity").notNull(),
    position: integer("position").notNull().default(0),
    /** A reviewed estimate on common foods, the user's own on theirs (DESIGN-8 3.4). */
    provenance: text("provenance", { enum: SERVING_PROVENANCES }).notNull().default("user"),
  },
  (t) => [
    // For own foods the composite FK pins the serving to the food's owner.
    // With MATCH SIMPLE a NULL owner skips the check, so the API must copy the
    // parent food's owner_id onto every serving it creates (B-020); catalog
    // servings (owner NULL) are written by the seed only.
    foreignKey({
      name: "food_serving_food_owner_fk",
      columns: [t.foodId, t.ownerId],
      foreignColumns: [foods.id, foods.ownerId],
    }).onDelete("cascade"),
    check("food_serving_kind_valid", oneOf(t.kind, SERVING_KINDS)),
    check("food_serving_common_requires_label_en", sql`${t.ownerId} IS NOT NULL OR ${t.labelEn} IS NOT NULL`),
    check("food_serving_quantity_positive", sql`${t.quantity} > 0`),
    check("food_serving_position_non_negative", sql`${t.position} >= 0`),
    check("food_serving_provenance_valid", oneOf(t.provenance, SERVING_PROVENANCES)),
    check("food_serving_provenance_owner", sql`(${t.provenance} = 'estimate') = (${t.ownerId} IS NULL)`),
    unique("food_serving_position_unique").on(t.foodId, t.position),
  ],
);

/**
 * The recipe of a common recipe dish (DESIGN-8 3.2, FOOD-16): the catalog foods one portion is made of, with
 * their grams, in order. Written by the seed only, from dishes.json; the dish's own row keeps the values
 * computed from them, so reads never join, and the seed recomputes them on every run (a table update). Common
 * rows only, so no owner: a component or a dish removed from the catalog takes its rows with it.
 */
export const dishComponents = pgTable(
  "dish_components",
  {
    dishFoodId: uuid("dish_food_id")
      .notNull()
      .references(() => foods.id, { onDelete: "cascade" }),
    foodId: uuid("food_id")
      .notNull()
      .references(() => foods.id, { onDelete: "cascade" }),
    grams: amount("grams").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ name: "dish_component_pk", columns: [t.dishFoodId, t.position] }),
    check("dish_component_grams_positive", sql`${t.grams} > 0`),
    check("dish_component_position_non_negative", sql`${t.position} >= 0`),
    check("dish_component_not_itself", sql`${t.dishFoodId} <> ${t.foodId}`),
    index("dish_components_food_idx").on(t.foodId),
  ],
);

/**
 * One food logged to a meal (spec 7.4). Everything needed to show and total
 * the entry is a snapshot, so later catalog edits or archiving change nothing.
 * The plain nutrient columns are the values for `quantity`; `basis_*` are the
 * food's per-100 values at logging time, kept so a later quantity correction
 * recalculates from the same basis.
 */
export const foodEntries = pgTable(
  "food_entries",
  {
    id: id(),
    ownerId: ownerId(),
    localDate: date("local_date", { mode: "string" }).notNull(),
    meal: text("meal", { enum: MEALS }).notNull(),
    foodId: uuid("food_id").references(() => foods.id, { onDelete: "set null" }),
    nameSnapshot: text("name_snapshot").notNull(),
    nameEnSnapshot: text("name_en_snapshot"),
    unitSnapshot: text("unit_snapshot", { enum: BASE_UNITS }).notNull(),
    quantity: amount("quantity").notNull(),
    ...nutrientColumns(),
    basisCalories: kcal("basis_calories"),
    basisProteinG: grams("basis_protein_g"),
    basisFatG: grams("basis_fat_g"),
    basisCarbG: grams("basis_carb_g"),
    basisSugarG: grams("basis_sugar_g"),
    basisFiberG: grams("basis_fiber_g"),
    basisSaltG: grams("basis_salt_g"),
    /**
     * The food's value sources at logging time (FOOD-15): scaling keeps a value's source, so the 算出 tag
     * and the tables' citation follow the snapshot. NULL on entries logged before FOOD-15.
     */
    ...nutrientSourceColumns(),
    /**
     * The amount is an estimated portion's grams (FOOD-14): logged or corrected from a candidate of
     * provenance `estimate` at its quantity. A snapshot like the rest; the day screen shows 「約」.
     */
    portionEstimate: boolean("portion_estimate").notNull().default(false),
    /**
     * The food was a recipe dish when logged (FOOD-16): its values are Steadum's estimate from a recipe. A
     * snapshot like the rest, set by the server from the food's origin; the day screen shows 「目安」.
     */
    estimateSnapshot: boolean("estimate_snapshot").notNull().default(false),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("food_entry_meal_valid", oneOf(t.meal, MEALS)),
    check("food_entry_unit_valid", oneOf(t.unitSnapshot, BASE_UNITS)),
    check("food_entry_quantity_positive", sql`${t.quantity} > 0`),
    ...nonNegativeNutrientChecks("food_entry", t),
    ...entrySourceChecks(t),
    index("food_entries_owner_date_idx").on(t.ownerId, t.localDate),
    index("food_entries_food_idx").on(t.foodId),
  ],
);

export const customMenus = pgTable(
  "custom_menus",
  {
    id: id(),
    ownerId: ownerId(),
    name: text("name").notNull(),
    note: text("note").notNull().default(""),
    archivedAt: timestamptz("archived_at"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("custom_menu_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    unique("custom_menu_id_owner_unique").on(t.id, t.ownerId),
    index("custom_menus_owner_idx").on(t.ownerId),
  ],
);

/** A food and its default amount inside a menu (spec 7.5). The unit is the food's `base_unit`. */
export const customMenuItems = pgTable(
  "custom_menu_items",
  {
    id: id(),
    ownerId: ownerId(),
    menuId: uuid("menu_id").notNull(),
    foodId: uuid("food_id")
      .notNull()
      .references(() => foods.id, { onDelete: "cascade" }),
    quantity: amount("quantity").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    foreignKey({
      name: "custom_menu_item_menu_fk",
      columns: [t.menuId, t.ownerId],
      foreignColumns: [customMenus.id, customMenus.ownerId],
    }).onDelete("cascade"),
    check("custom_menu_item_quantity_positive", sql`${t.quantity} > 0`),
    check("custom_menu_item_position_non_negative", sql`${t.position} >= 0`),
    unique("custom_menu_item_position_unique").on(t.menuId, t.position),
    index("custom_menu_items_food_idx").on(t.foodId),
  ],
);

/**
 * Daily nutrition target sets (spec 7.6). The target for day d is the row
 * with the latest `effective_from <= d`.
 */
export const nutritionTargets = pgTable(
  "nutrition_targets",
  {
    id: id(),
    ownerId: ownerId(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    calories: kcal("calories").notNull(),
    proteinG: grams("protein_g").notNull(),
    fatG: grams("fat_g").notNull(),
    carbG: grams("carb_g").notNull(),
    // The split the grams were derived from (DESIGN-7); NULL for a set saved in grams only.
    proteinPct: smallint("protein_pct"),
    fatPct: smallint("fat_pct"),
    carbPct: smallint("carb_pct"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("nutrition_target_calories_positive", sql`${t.calories} > 0`),
    // IS NOT NULL on each share: with only one NULL the second branch would be NULL, which a CHECK lets through.
    check(
      "nutrition_target_pfc_split",
      sql`(${t.proteinPct} IS NULL AND ${t.fatPct} IS NULL AND ${t.carbPct} IS NULL) OR (${t.proteinPct} IS NOT NULL AND ${t.fatPct} IS NOT NULL AND ${t.carbPct} IS NOT NULL AND ${t.proteinPct} BETWEEN 0 AND 100 AND ${t.fatPct} BETWEEN 0 AND 100 AND ${t.carbPct} BETWEEN 0 AND 100 AND ${t.proteinPct} + ${t.fatPct} + ${t.carbPct} = 100)`,
    ),
    check("nutrition_target_protein_non_negative", sql`${t.proteinG} >= 0`),
    check("nutrition_target_fat_non_negative", sql`${t.fatG} >= 0`),
    check("nutrition_target_carb_non_negative", sql`${t.carbG} >= 0`),
    unique("nutrition_target_one_per_owner_date").on(t.ownerId, t.effectiveFrom),
  ],
);
