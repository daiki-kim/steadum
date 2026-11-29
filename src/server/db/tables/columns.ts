import { sql } from "drizzle-orm";
import { integer, numeric, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Shared column builders. Names are spelled out (snake_case) so the schema
 * reads the same as the generated SQL.
 *
 * Decimal columns use `mode: "number"`: the values (kg, g, kcal) are small and
 * have few decimals, and API code wants numbers, not strings.
 */

export const id = () => uuid("id").primaryKey().defaultRandom();

export const version = () => integer("version").notNull().default(1);

export const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** kg with gram precision. */
export const kg = (name: string) => numeric(name, { precision: 7, scale: 3, mode: "number" });

/** Amount in g or ml. */
export const amount = (name: string) => numeric(name, { precision: 10, scale: 3, mode: "number" });

/** kcal. */
export const kcal = (name: string) => numeric(name, { precision: 9, scale: 2, mode: "number" });

/** g of a nutrient. */
export const grams = (name: string) => numeric(name, { precision: 9, scale: 3, mode: "number" });

/** `CHECK (<column> IN (...))` for a text enum. */
export function oneOf(column: unknown, values: readonly string[]) {
  return sql`${column} IN (${sql.join(
    values.map((value) => sql.raw(`'${value.replace(/'/g, "''")}'`)),
    sql`, `,
  )})`;
}
