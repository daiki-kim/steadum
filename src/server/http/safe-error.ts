/**
 * What an unexpected error may put in the server log (SEC-6).
 *
 * Drizzle wraps every failed statement in a `DrizzleQueryError` whose message
 * (and so its stack) is `Failed query: <sql>\nparams: <values>`: the bound
 * values are emails, Google `sub`s, session-token hashes and health records.
 * Postgres' own messages and details quote values too (`invalid input syntax
 * for type uuid: "…"`, `Key (email)=(…)`). This summary keeps what explains a
 * failure — the error's name, the SQL text, the SQLSTATE, the constraint,
 * table and column — and never the values.
 */

export type SafeErrorSummary = {
  name: string;
  message?: string;
  /** The statement text, with `$1`-style placeholders only. */
  query?: string;
  /** SQLSTATE. */
  code?: string;
  severity?: string;
  constraint?: string;
  table?: string;
  column?: string;
  routine?: string;
  stack?: string;
  cause?: SafeErrorSummary;
};

const MAX_DEPTH = 4;
const STACK_FRAMES = 8;

type Fields = Record<string, unknown>;

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** Drizzle's `DrizzleQueryError`: a `query` string and its `params` list. */
const isDrizzleQueryError = (error: Fields) => typeof error.query === "string" && Array.isArray(error.params);

/** A Postgres server error as the `postgres` driver raises it (SQLSTATE in `code`, plus `severity`). */
const isPostgresError = (error: Fields) =>
  typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) && (error.name === "PostgresError" || typeof error.severity === "string");

/** Cuts anything from a `params:` line on: a message that quotes a Drizzle message carries the values there. */
const withoutParams = (value: string) => value.replace(/(^|\n)\s*params:[\s\S]*$/, "");

/** The stack's call frames only: its first line repeats the message. */
function framesOf(stack: unknown): string | undefined {
  if (typeof stack !== "string") return undefined;
  const frames = stack
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, STACK_FRAMES);
  return frames.length > 0 ? frames.join("\n") : undefined;
}

export function safeError(error: unknown, depth = 0): SafeErrorSummary {
  if (error === null || typeof error !== "object") return { name: typeof error };
  const fields = error as Fields;
  const name = text(fields.name) ?? text(fields.constructor?.name as unknown) ?? "Error";
  const cause = depth < MAX_DEPTH && fields.cause !== undefined ? safeError(fields.cause, depth + 1) : undefined;

  if (isDrizzleQueryError(fields)) {
    return { name: "DrizzleQueryError", query: fields.query as string, stack: framesOf(fields.stack), ...(cause ? { cause } : {}) };
  }
  if (isPostgresError(fields)) {
    const summary: SafeErrorSummary = { name, code: fields.code as string };
    const extra = {
      severity: text(fields.severity),
      constraint: text(fields.constraint_name),
      table: text(fields.table_name),
      column: text(fields.column_name),
      routine: text(fields.routine),
    };
    for (const [key, value] of Object.entries(extra)) if (value) summary[key as keyof typeof extra] = value;
    return cause ? { ...summary, cause } : summary;
  }
  const message = typeof fields.message === "string" ? withoutParams(fields.message) : undefined;
  const code = text(fields.code);
  return {
    name,
    ...(message ? { message } : {}),
    ...(code ? { code } : {}),
    ...(framesOf(fields.stack) ? { stack: framesOf(fields.stack) } : {}),
    ...(cause ? { cause } : {}),
  };
}
