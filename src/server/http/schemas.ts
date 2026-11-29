import { z } from "zod";

/**
 * Shared zod building blocks. zod never coerces here: `"12"` is not a number
 * and `1.5` is not an int, both are 422 (never truncated).
 */

export const INT4_MIN = -2_147_483_648;
export const INT4_MAX = 2_147_483_647;

/** A resource id (path or body). */
export const idParam = z.uuid();

/**
 * An integer that fits a Postgres `integer` column. Use it (not bare
 * `z.number().int()`, which allows up to 2^53) for every integer bound for an
 * int4 column, so an oversized value is a 422 on the field.
 */
export const int4Field = z.number().int().min(INT4_MIN).max(INT4_MAX);

/** The `version` a client read; required on every update of a versioned resource. */
export const versionField = int4Field.min(1);

/**
 * An integer query parameter (`?limit=20`). Only plain decimal digits with an
 * optional leading `-` are accepted: `1.5`, `1e2`, `+5`, ` 5`, `0x10` and `""`
 * are 422. Defaults to the int4 range; pass `min` / `max` to narrow it.
 */
export function queryInt(range: { min?: number; max?: number } = {}) {
  return z
    .string()
    .regex(/^-?\d+$/, { error: "Must be a whole number." })
    .transform(Number)
    .pipe(z.number().int().min(range.min ?? INT4_MIN).max(range.max ?? INT4_MAX));
}
