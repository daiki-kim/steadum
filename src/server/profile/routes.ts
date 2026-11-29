import { defineRoute, ok, type AuthResolver } from "@/server/http";

import { profilePatchSchema } from "./schema";
import { getProfile, updateProfile } from "./service";

/**
 * `/api/v1/profile` (spec 4.3, 12.1). Built from a resolver so tests can pass
 * their own; the route file passes `sessionAuth`.
 *
 * - `GET` → the profile; a first-time user gets the defaults (200).
 * - `PATCH { version, ...fields }` → the updated profile. Omitted keys are
 *   kept, `null` clears an optional value, a stale `version` is a 409
 *   `version_conflict` carrying the latest profile.
 */
export function profileRoutes(auth: AuthResolver) {
  const GET = defineRoute({
    auth,
    handler: async ({ user, tx }) => ok(await getProfile(tx, user.id)),
  });

  const PATCH = defineRoute({
    auth,
    idempotent: true,
    body: profilePatchSchema,
    constraints: {
      profile_locale_valid: { field: "locale" },
      profile_bmr_sex_valid: { field: "bmrSex" },
      profile_activity_factor_range: { field: "activityFactor" },
      profile_height_positive: { field: "heightCm" },
    },
    handler: async ({ user, body, tx }) => ok(await updateProfile(tx, user.id, body)),
  });

  return { GET, PATCH };
}
