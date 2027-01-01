import { createHash } from "node:crypto";

import { getTableColumns, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";

import * as schema from "./schema";
import { exercises, foodServings, foods } from "./schema";
import { NUTRIENT_SOURCE_KEYS, nutrientSources } from "./tables/meals";
import { catalogExercises } from "./seed-data/exercises";
import { catalogFoods } from "./seed-data/foods";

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

/** `SET col = excluded.col` for the given columns, for an upsert. */
function excludedSet<T extends PgTable>(table: T, keys: (keyof T["_"]["columns"] & string)[]): Record<string, SQL> {
  const columns = getTableColumns(table);
  return Object.fromEntries(
    keys.map((key) => [key, sql.raw(`excluded."${columns[key]!.name}"`)]),
  );
}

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

export function catalogFoodRows(): (typeof foods.$inferInsert)[] {
  return catalogFoods.map((food) => ({
    id: catalogId("food", food.slug),
    ownerId: null,
    catalogSlug: food.slug,
    name: food.name,
    nameEn: food.nameEn,
    kind: food.kind,
    baseUnit: food.baseUnit,
    ...food.nutrients,
    // The first seed holds typical label values (B-002); FOOD-11 turns table twins into table foods.
    origin: "typical" as const,
    ...nutrientSources(food.nutrients, "typical"),
  }));
}

export function catalogServingRows(): (typeof foodServings.$inferInsert)[] {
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
 * Seeds the shared reference data (common exercises and foods) into `url`.
 *
 * Idempotent: it runs on every `make up` and on every per-run test database
 * (tests/support/test-database.ts). Rows are upserted by their slug-derived
 * id, so a re-run is a no-op and an edited seed value updates the catalog row
 * in place. Past records are unaffected because they hold snapshots. Rows
 * removed from the seed data are not deleted.
 */
export async function runSeed(url: string): Promise<void> {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  const db = drizzle(client, { schema });
  try {
    await db.transaction(async (tx) => {
      await tx
        .insert(exercises)
        .values(catalogExerciseRows())
        .onConflictDoUpdate({
          target: exercises.id,
          set: excludedSet(exercises, [
            "name",
            "category",
            "muscleTags",
            "equipment",
            "recordMode",
            "sideMultiplier",
          ]),
        });
      await tx
        .insert(foods)
        .values(catalogFoodRows())
        .onConflictDoUpdate({
          target: foods.id,
          set: excludedSet(foods, [
            "name",
            "nameEn",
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
            ...Object.values(NUTRIENT_SOURCE_KEYS),
          ]),
        });
      await tx
        .insert(foodServings)
        .values(catalogServingRows())
        .onConflictDoUpdate({
          target: foodServings.id,
          set: excludedSet(foodServings, ["kind", "label", "labelEn", "quantity", "provenance"]),
        });
    });
  } finally {
    await client.end();
  }
}
