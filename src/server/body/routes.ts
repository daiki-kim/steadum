import { created, defineRoute, noContent, notFound, ok, type AuthResolver, type ConstraintMap } from "@/server/http";

import { dateParams, deleteBodySchema, listQuerySchema, saveBodyRecordSchema, trendQuerySchema } from "./schema";
import { deleteRecord, getRecord, getTrend, listRecords, saveRecord } from "./service";

const constraints: ConstraintMap = {
  // Checked by zod first; these only translate a value that slipped past it.
  body_record_weight_positive: { field: "weightKg", message: "Must be greater than 0." },
  body_record_body_fat_range: { field: "bodyFatPercent", message: "Must be between 0 and 100." },
  // `saveRecord` turns a same-day insert into a 409 version_conflict; this is a last resort.
  body_record_one_per_owner_date: { status: 409, code: "conflict", field: "date", message: "The day already has a record." },
};

/**
 * `/api/v1/body-records/**` (spec 8). Built from a resolver so tests can pass
 * their own; the route files pass `sessionAuth`.
 *
 * - `GET ?before=&limit=` → `{ today, items, hasMore }`: the owner's records,
 *   newest first; `today` is the owner's local date.
 * - `GET /trend?from=&to=` → points and the start, latest and change of the period.
 * - `GET /[date]` → the day's record, else 404 (also for a malformed date).
 * - `PUT /[date]` `{ weightKg, bodyFatPercent, version }` → 201 created /
 *   200 updated, the record with `firstOfKind` (MOTION-3: created while the
 *   owner had no other record; an update is never first). `version: null` on a day that has a record (an unconfirmed
 *   re-entry) and a stale version are 409 `version_conflict` with the record.
 *   A future date is 422.
 * - `DELETE /[date]` `{ version }` → 204. `version` (required) is the version the
 *   user confirmed deleting; a record changed since is 409 `version_conflict`
 *   with the record (kept), no record is 404.
 */
export function bodyRecordRoutes(auth: AuthResolver) {
  const list = {
    GET: defineRoute({
      auth,
      query: listQuerySchema,
      handler: async ({ user, query, tx }) => ok(await listRecords(tx, user.id, query)),
    }),
  };

  const trend = {
    GET: defineRoute({
      auth,
      query: trendQuerySchema,
      handler: async ({ user, query, tx }) => ok(await getTrend(tx, user.id, query)),
    }),
  };

  const item = {
    GET: defineRoute({
      auth,
      params: dateParams,
      handler: async ({ user, params, tx }) => {
        const record = await getRecord(tx, user.id, params.date);
        if (!record) throw notFound();
        return ok(record);
      },
    }),
    PUT: defineRoute({
      auth,
      idempotent: true,
      params: dateParams,
      body: saveBodyRecordSchema,
      constraints,
      handler: async ({ user, params, body, tx }) => {
        const { version, ...values } = body;
        const saved = await saveRecord(tx, user.id, params.date, values, version);
        const answer = { ...saved.record, firstOfKind: saved.firstOfKind };
        return saved.created ? created(answer) : ok(answer);
      },
    }),
    DELETE: defineRoute({
      auth,
      idempotent: true,
      params: dateParams,
      body: deleteBodySchema,
      handler: async ({ user, params, body, tx }) => {
        await deleteRecord(tx, user.id, params.date, body.version);
        return noContent();
      },
    }),
  };

  return { list, trend, item };
}
