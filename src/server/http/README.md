# `src/server/http` — shared foundation for API routes

Every Route Handler under `/api/v1/*` is written with `defineRoute`. Authentication, input validation, the error shape, idempotency, transactions and the translation of constraint violations live here; handlers contain only the business logic.

The only exceptions are `/api/v1/health/*` and `/api/v1/version`, which stay plain Route Handlers. They must return 503 even when the database is down, and a health check that cannot open a transaction does not fit what `defineRoute` assumes (a database transaction and the JSON error shape).

Also an exception (SEC-6): `POST /api/v1/auth/login-nonce` (`loginNonceRoute` in src/server/auth/routes.ts). It touches no database, and the login page must get its Google button while the database is down. It keeps the Origin check, the JSON error shape and `Cache-Control: no-store` by hand.

## Writing a new route (example: updating a body record)

```ts
// src/app/api/v1/body-records/[id]/route.ts
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { bodyRecords } from "@/server/db/schema";
import { sessionAuth } from "@/server/auth"; // the AuthResolver provided by B-004
import { defineRoute, idParam, ok, updateVersioned, versionField } from "@/server/http";

const present = (row: typeof bodyRecords.$inferSelect) => ({ id: row.id, weightKg: row.weightKg, version: row.version });

export const PATCH = defineRoute({
  auth: sessionAuth,                       // required; "public" only for public routes
  idempotent: true,                        // set on mutations (makes Idempotency-Key required)
  params: z.object({ id: idParam }),       // an invalid id is a 404 (same body as an unknown id)
  body: z.object({
    version: versionField,                 // 1.5 or "1" is a 422
    weightKg: z.number().positive().optional(),          // omitted = keep
    bodyFatPercent: z.number().positive().nullable().optional(), // null = clear
  }),
  constraints: {                           // constraints left to the DB → field / code
    body_record_one_per_owner_date: { field: "localDate", code: "duplicate_date" },
  },
  handler: async ({ user, params, body, tx }) => {
    const { version, ...changes } = body;
    const owned = and(eq(bodyRecords.id, params.id), eq(bodyRecords.ownerId, user.id));
    const row = await updateVersioned({
      update: () =>
        tx.update(bodyRecords)
          .set({ ...changes, version: sql`${bodyRecords.version} + 1` })
          .where(and(owned, eq(bodyRecords.version, version)))
          .returning().then((rows) => rows[0]),
      load: () => tx.select().from(bodyRecords).where(owned).then((rows) => rows[0]),
      represent: present,                  // the latest value included in a 409 version_conflict
    });
    return ok(present(row));
  },
});
```

## Rules

- **Error shape**: `{ error: { code, message, fields? } }`. Only `409 version_conflict` puts the latest representation in `error.current`. `message` is a short English summary and never contains driver or SQL text.
- **Status codes**: 400 unreadable request (invalid JSON, missing or invalid `Idempotency-Key`) / 401 unauthenticated / 404 `not_found` / 409 unique constraint or version conflict / 413 `payload_too_large` / 422 `validation_failed` (with `fields`) / 500 `internal_error`.
- **Only one kind of 404**: another user's ID, an unknown ID and a malformed path ID all use `notFound()`, and the body is always the same. In a handler, look the row up with `owner_id = user.id` and `throw notFound()` if it is missing.
- **When the body carries the ID of another resource**, do not rely on the FK: check that it is either a shared catalog row (`owner_id IS NULL`) or the user's own row, and otherwise return `notFound()`.
- **Numbers**: zod does not coerce. `"12"` and `1.5` are 422. Do not use `z.coerce`.
  - Integers stored in int4 columns use `int4Field` (`z.number().int()` lets values up to 2^53 through). `versionField` is also limited to the int4 range. An out-of-range value that reaches the database becomes 22003 → 422 anyway, but zod rejects it first so the error is attached to the field.
  - Integers in the query string use `queryInt({ min, max })`. Only decimal digits are accepted; `1.5`, `1e2`, `+5` and the empty string are 422.
- **Partial updates**: an `optional()` key that is omitted is kept; sending `null` to a `nullable()` key clears it. drizzle's `.set()` does not write `undefined` keys, so the body can be passed as is. Pin both cases with tests.
- **Transactions**: handlers use only `ctx.tx`. Throwing rolls back every write. Do not call `getDb()` directly (it would not share the transaction with the idempotency record).
  - The default isolation level is read committed. To read several tables from one snapshot (exports and the like), use `isolation: "repeatable read"`. Serialization failures (40001) and deadlocks (40P01) rerun the whole transaction up to 3 times, so a handler must have no side effects outside `tx`.
  - To swallow an expected conflict and carry on (for example catching a unique violation and switching to another path), trigger it inside `await tx.transaction(async (sp) => ...)` (a savepoint). A statement that fails on the outer `tx` aborts the whole transaction, and every later statement fails.
- **Responses**: `ok(body, headers?)` / `created(body, headers?)` / `noContent()`, or `{ status, body, headers }`. `Cache-Control` is always `no-store` and cannot be overridden. Returning a non-2xx response sends it as is, but rolls back the writes and does not record idempotency. Errors are normally thrown (`HttpError` / `notFound()` and so on).
- **Idempotency**: routes with `idempotent: true` require `Idempotency-Key` (1–255 characters of ASCII without whitespace). The scope is (owner, `METHOD /actual-path`, key), and the actual path includes the resource ID. The same key with a different body or query is 422 `idempotency_key_reused`. Only 2xx responses are recorded, and they expire after 24 hours. Expired records are deleted, up to 100 at a time, on each idempotent request. A replayed response carries `Idempotent-Replayed: true` and reproduces only the headers in `REPLAYED_HEADERS` (Content-Type, Content-Disposition, Location); `Set-Cookie` and the like are not resent.
- **Body size (SEC-6)**: a JSON body is read up to `MAX_JSON_BODY_BYTES` (64 KB). A larger `Content-Length` is refused before reading, and a streamed body as soon as it passes the limit: 413 `payload_too_large`. Caddy refuses bodies over 256 KB before they reach the app. Routes without `body` never read it.
- **Logs (SEC-6)**: never log a caught error as is. Use `safeError(error)`: a Drizzle error's message carries the bound values (emails, subs, token hashes, health values). `defineRoute` already does this for unexpected errors; tests/unit/policy/safe-error-logs.test.ts checks every server log call.
- **Several values of one header**: `headers: { "Set-Cookie": [a, b] }` sends the header once per value.
- **Body format**: routes with a body require `Content-Type: application/json` (`+json` is also accepted); anything else is 415 `unsupported_media_type`. This rejects the form bodies a browser can send without a CORS preflight (text/plain, urlencoded, multipart).
- **Authentication and CSRF**: an `AuthResolver` may return `null` (→ 401) or stop the request by throwing an `HttpError` (for example `throw new HttpError(403, "csrf_failed", "...")` on an Origin mismatch). Public POSTs before login (`/api/v1/auth/login` and so on) have no resolver, so their CSRF check is done in the middleware / proxy.
- **Constraint violations**: 23505 → 409 `conflict`; 23514 / 23503 / 23502 → 422 `validation_failed`. `constraints` overrides `field` / `code` / `message` / `status` per constraint name. Anything the app can validate is rejected by zod first.
- **Tests**: as in `tests/integration/http/support.ts`, pass a test-only `AuthResolver` and call the handler directly. Do not add test endpoints to production routes.
