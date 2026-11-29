import { HttpError } from "./errors";

/**
 * Database constraint violations (and value-range errors) → 409 / 422 (never 500).
 *
 * | SQLSTATE | meaning      | default status / code              |
 * | -------- | ------------ | ---------------------------------- |
 * | 23505    | unique       | 409 `conflict`                     |
 * | 23514    | CHECK        | 422 `validation_failed`            |
 * | 23503    | foreign key  | 422 `validation_failed`            |
 * | 23502    | NOT NULL     | 422 `validation_failed`            |
 * | 22003    | out of range | 422 `validation_failed`            |
 * | 22001    | too long     | 422 `validation_failed`            |
 *
 * A route passes a `ConstraintMap` (constraint name → field / code) so the
 * client learns which input caused it. Unmapped constraints still get the
 * default status, without `fields`. The driver's message (which can contain
 * SQL, table names and values) is never copied into the response.
 */

export type ConstraintRule = {
  /** Request field to blame, e.g. `localDate`. */
  field?: string;
  /** Overrides the default code (`conflict` / `validation_failed`). */
  code?: string;
  /** Text for `fields[field]` and `message`. */
  message?: string;
  /** Overrides the default status for this constraint. */
  status?: 409 | 422;
};

export type ConstraintMap = Record<string, ConstraintRule>;

type PgErrorFields = { code?: string; constraint_name?: string };

const DEFAULTS: Record<string, { status: 409 | 422; code: string; message: string }> = {
  "23505": { status: 409, code: "conflict", message: "The value conflicts with an existing record." },
  "23514": { status: 422, code: "validation_failed", message: "A value is out of the allowed range." },
  "23503": { status: 422, code: "validation_failed", message: "A referenced record does not exist." },
  "23502": { status: 422, code: "validation_failed", message: "A required value is missing." },
  // Not constraint names, but the same kind of mistake: a value the column cannot hold.
  "22003": { status: 422, code: "validation_failed", message: "A number is out of range." },
  "22001": { status: 422, code: "validation_failed", message: "A value is too long." },
};

/** Finds the Postgres error fields, whether the driver error is thrown directly or wrapped (drizzle sets `cause`). */
export function postgresError(error: unknown): PgErrorFields | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const fields = current as PgErrorFields & { cause?: unknown };
    if (typeof fields.code === "string" && /^[0-9A-Z]{5}$/.test(fields.code)) return fields;
    current = fields.cause;
  }
  return undefined;
}

/**
 * Returns the HttpError for a constraint violation, or `undefined` if `error`
 * is not one (the caller then treats it as unexpected).
 */
export function translateConstraintError(error: unknown, map: ConstraintMap = {}): HttpError | undefined {
  const pg = postgresError(error);
  const fallback = pg?.code ? DEFAULTS[pg.code] : undefined;
  if (!pg || !fallback) return undefined;

  const rule = (pg.constraint_name && map[pg.constraint_name]) || {};
  const message = rule.message ?? fallback.message;
  return new HttpError(rule.status ?? fallback.status, rule.code ?? fallback.code, message, {
    fields: rule.field ? { [rule.field]: message } : undefined,
  });
}
