import { z } from "zod";

import type { profiles } from "@/server/db/schema";
import { versionField } from "@/server/http";
import {
  BIRTH_DATE_MIN,
  BMR_SEXES,
  DEFAULT_TIME_ZONE,
  isOfferedTimeZone,
  isValidActivityFactor,
  isValidHeightCm,
  LOCALES,
  type Profile,
} from "@/shared/profile";
import { compareDate, isValidLocalDate } from "@/shared/time";

/** What a first-time user sees: the `profiles` column defaults (spec 4.3). */
export const DEFAULT_PROFILE: Profile = {
  locale: "ja",
  timezone: DEFAULT_TIME_ZONE,
  heightCm: null,
  birthDate: null,
  bmrSex: null,
  activityFactor: null,
  version: 1,
};

const FIELDS = ["locale", "timezone", "heightCm", "birthDate", "bmrSex", "activityFactor"] as const;

/**
 * `PATCH /api/v1/profile`. A key left out keeps its value; `null` clears the
 * optional values (height, birth date, BMR sex, activity factor). Language
 * and time zone always have a value. There is no display name (SEC-7): a
 * `displayName` key is refused like any unknown key. Numbers are never coerced
 * (`"170"` is a 422). The birth date's upper bound (today in the owner's time
 * zone) needs the profile, so the handler checks it.
 */
export const profilePatchSchema = z
  .strictObject({
    version: versionField,
    locale: z.enum(LOCALES).optional(),
    timezone: z.string().refine(isOfferedTimeZone, { error: "Must be one of the offered time zones." }).optional(),
    heightCm: z
      .number()
      .refine(isValidHeightCm, { error: "Must be 50 to 250 cm with at most one decimal place." })
      .nullable()
      .optional(),
    birthDate: z
      .string()
      .refine(isValidLocalDate, { error: "Must be a date in YYYY-MM-DD form." })
      .refine((date) => !isValidLocalDate(date) || compareDate(date, BIRTH_DATE_MIN) >= 0, { error: "Must be 1900-01-01 or later." })
      .nullable()
      .optional(),
    bmrSex: z.enum(BMR_SEXES).nullable().optional(),
    activityFactor: z
      .number()
      .refine(isValidActivityFactor, { error: "Must be 1.2 to 1.9 with at most two decimal places." })
      .nullable()
      .optional(),
  })
  .refine((body) => FIELDS.some((field) => body[field] !== undefined), { error: "Nothing to change." });

export type ProfilePatch = z.output<typeof profilePatchSchema>;

export function presentProfile(row: typeof profiles.$inferSelect): Profile {
  return {
    locale: row.locale,
    timezone: row.timezone,
    heightCm: row.heightCm,
    birthDate: row.birthDate,
    bmrSex: row.bmrSex,
    activityFactor: row.activityFactor,
    version: row.version,
  };
}
