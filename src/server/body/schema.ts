import { z } from "zod";

import type { bodyRecords } from "@/server/db/schema";
import { queryInt, versionField } from "@/server/http";
import {
  BODY_FAT_DECIMALS,
  BODY_FAT_MAX,
  BODY_FAT_MIN,
  BODY_LIST_LIMIT_MAX,
  hasAtMostDecimals,
  WEIGHT_DECIMALS,
  WEIGHT_KG_MAX,
  WEIGHT_KG_MIN,
  type BodyRecord,
} from "@/shared/body";
import { isValidLocalDate } from "@/shared/time";

const localDate = z.string().refine(isValidLocalDate, { error: "Must be a date in YYYY-MM-DD form." });

/** `/body-records/[date]`: a malformed date is the same 404 as an unknown one (B-003). */
export const dateParams = z.object({ date: localDate });

const weightKg = z
  .number()
  .min(WEIGHT_KG_MIN)
  .max(WEIGHT_KG_MAX)
  .refine((value) => hasAtMostDecimals(value, WEIGHT_DECIMALS), { error: `Must have at most ${WEIGHT_DECIMALS} decimal places.` });

const bodyFatPercent = z
  .number()
  .min(BODY_FAT_MIN)
  .max(BODY_FAT_MAX)
  .refine((value) => hasAtMostDecimals(value, BODY_FAT_DECIMALS), { error: `Must have at most ${BODY_FAT_DECIMALS} decimal place.` });

/**
 * `PUT /api/v1/body-records/[date]`: the whole record. Every key is required
 * (a PUT replaces the record, so an omitted body fat percentage must not silently clear or
 * keep it); `bodyFatPercent: null` means not measured. `version` is the
 * version of the day's record the input is based on, or `null` when the client
 * saw no record that day.
 */
export const saveBodyRecordSchema = z.strictObject({
  weightKg,
  bodyFatPercent: bodyFatPercent.nullable(),
  version: versionField.nullable(),
});

export type BodyRecordValues = { weightKg: number; bodyFatPercent: number | null };

/** `GET /api/v1/body-records?before=&limit=`: records dated before `before`, newest first. */
export const listQuerySchema = z.object({
  before: localDate.optional(),
  limit: queryInt({ min: 1, max: BODY_LIST_LIMIT_MAX }).optional(),
});

/**
 * `DELETE /api/v1/body-records/[date]` body: the version of the record the
 * user confirmed deleting. In the body, not a `?version=` query, so the
 * client's version chaining (same path + body `version`, B-006) carries a
 * queued delete onto the version a queued correction produced (lessons).
 */
export const deleteBodySchema = z.strictObject({
  version: versionField,
});

/** `GET /api/v1/body-records/trend?from=&to=` (both inclusive). */
export const trendQuerySchema = z.object({
  from: localDate.optional(),
  to: localDate.optional(),
});

export function presentRecord(row: typeof bodyRecords.$inferSelect): BodyRecord {
  return { date: row.localDate, weightKg: row.weightKg, bodyFatPercent: row.bodyFatPercent, version: row.version };
}
