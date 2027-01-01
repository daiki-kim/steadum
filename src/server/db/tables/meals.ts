import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
  type PgColumn,
} from "drizzle-orm/pg-core";

import { amount, createdAt, grams, id, kcal, oneOf, timestamptz, updatedAt, version } from "./columns";
import { BASE_UNITS, FOOD_KINDS, MEALS, SERVING_KINDS } from "./enums";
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
    uniqueIndex("food_catalog_slug_unique").on(t.catalogSlug).where(sql`${t.ownerId} IS NULL`),
    unique("food_id_owner_unique").on(t.id, t.ownerId),
    index("foods_owner_idx").on(t.ownerId),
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
    unique("food_serving_position_unique").on(t.foodId, t.position),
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
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("food_entry_meal_valid", oneOf(t.meal, MEALS)),
    check("food_entry_unit_valid", oneOf(t.unitSnapshot, BASE_UNITS)),
    check("food_entry_quantity_positive", sql`${t.quantity} > 0`),
    ...nonNegativeNutrientChecks("food_entry", t),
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
