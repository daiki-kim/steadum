import { z } from "zod";

import { idParam, versionField } from "@/server/http";
import {
  BODY_FAT_DECIMALS,
  BODY_FAT_MAX,
  BODY_FAT_MIN,
  hasAtMostDecimals,
  WEIGHT_DECIMALS,
  WEIGHT_KG_MAX,
  WEIGHT_KG_MIN,
} from "@/shared/body";
import { BODY_GOAL_END_STATUSES } from "@/shared/goals";
import { isValidLocalDate } from "@/shared/time";

/** `/body-goals/[id]`: a malformed id is the same 404 as an unknown one (B-003). */
export const idParams = z.object({ id: idParam });

// The same ranges as a body composition record (src/shared/body): a target is a value the user could record.
const targetWeightKg = z
  .number()
  .min(WEIGHT_KG_MIN)
  .max(WEIGHT_KG_MAX)
  .refine((value) => hasAtMostDecimals(value, WEIGHT_DECIMALS), { error: `Must have at most ${WEIGHT_DECIMALS} decimal places.` });

const targetBodyFatPercent = z
  .number()
  .min(BODY_FAT_MIN)
  .max(BODY_FAT_MAX)
  .refine((value) => hasAtMostDecimals(value, BODY_FAT_DECIMALS), { error: `Must have at most ${BODY_FAT_DECIMALS} decimal place.` });

const localDate = z.string().refine(isValidLocalDate, { error: "Must be a date in YYYY-MM-DD form." });

/**
 * `POST /api/v1/body-goals`: starts a goal. The target weight is required; the target
 * body fat percentage and the deadline may be omitted or `null` (not set). The start
 * values are not sent: the server snapshots the latest body composition.
 */
export const startGoalSchema = z.strictObject({
  targetWeightKg,
  targetBodyFatPercent: targetBodyFatPercent.nullable().optional(),
  deadline: localDate.nullable().optional(),
});

export type StartGoalValues = z.infer<typeof startGoalSchema>;

/**
 * `PATCH /api/v1/body-goals/[id]`: ends the active goal as achieved or cancelled. The
 * only change a goal takes (its targets are fixed; a new target is a new goal).
 */
export const endGoalSchema = z.strictObject({
  version: versionField,
  status: z.enum(BODY_GOAL_END_STATUSES),
});
