import { inspect } from "node:util";

import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";

import { safeError } from "@/server/http/safe-error";

const EMAIL = "owner-secret@example.com";
const SUB = "google-sub-1234567890";

/** What the postgres driver raises (src: node_modules/postgres/src/errors.js). */
function postgresError(fields: Record<string, string>): Error {
  const error = new Error(fields.message ?? "") as Error & Record<string, string>;
  error.name = "PostgresError";
  Object.assign(error, fields);
  return error;
}

const logged = (value: unknown) => inspect(value, { depth: 10 });

describe("safeError", () => {
  it("keeps a Drizzle query's SQL and the SQLSTATE, never its bound values", () => {
    const cause = postgresError({
      message: `duplicate key value violates unique constraint "users_email_key"`,
      detail: `Key (email)=(${EMAIL}) already exists.`,
      code: "23505",
      severity: "ERROR",
      constraint_name: "users_email_key",
      table_name: "users",
      routine: "_bt_check_unique",
    });
    const error = new DrizzleQueryError('insert into "users" ("google_sub", "email") values ($1, $2)', [SUB, EMAIL], cause);
    // The raw error, as the log printed it before SEC-6, leaks both.
    expect(logged(error)).toContain(EMAIL);

    const summary = safeError(error);
    expect(summary).toMatchObject({
      name: "DrizzleQueryError",
      query: 'insert into "users" ("google_sub", "email") values ($1, $2)',
      cause: { name: "PostgresError", code: "23505", severity: "ERROR", constraint: "users_email_key", table: "users", routine: "_bt_check_unique" },
    });
    expect(summary.stack).toMatch(/^\s+at /);
    expect(logged(summary)).not.toContain(EMAIL);
    expect(logged(summary)).not.toContain(SUB);
    expect(logged(summary)).not.toMatch(/params/);
  });

  it("drops a Postgres message that quotes the value", () => {
    const summary = safeError(postgresError({ message: `invalid input syntax for type uuid: "${EMAIL}"`, code: "22P02", severity: "ERROR" }));
    expect(summary).toEqual({ name: "PostgresError", code: "22P02", severity: "ERROR" });
  });

  it("keeps an ordinary error's message and frames, and cuts a quoted Drizzle message at its params", () => {
    expect(safeError(new TypeError("x is not a function"))).toMatchObject({ name: "TypeError", message: "x is not a function", stack: expect.stringMatching(/^\s+at /) });
    const wrapped = new Error(`load failed: Failed query: select 1\nparams: ${EMAIL}`, { cause: new Error(`connect ECONNREFUSED 127.0.0.1:5432`) });
    const summary = safeError(wrapped);
    expect(summary.message).toBe("load failed: Failed query: select 1");
    expect(summary.cause?.message).toBe("connect ECONNREFUSED 127.0.0.1:5432");
    expect(logged(summary)).not.toContain(EMAIL);
  });

  it("names a non-error throw by its type only", () => {
    expect(safeError(EMAIL)).toEqual({ name: "string" });
    expect(safeError(undefined)).toEqual({ name: "undefined" });
  });
});
