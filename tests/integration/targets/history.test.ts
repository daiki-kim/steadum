import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { nutritionTargets, profiles } from "@/server/db/schema";
import { nutritionTargetRoutes } from "@/server/targets";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * `GET /api/v1/nutrition-targets/history` (B-022): the meals screen's target
 * history and the "today" a save starts on, so the form can send the version
 * of today's set.
 */

const db = getTestDb();
const routes = nutritionTargetRoutes(testAuth);
const PATH = "/api/v1/nutrition-targets/history";

/** A set saved before percentages existed (grams only) and one saved with them (DESIGN-7). */
const A = { calories: 2200, proteinG: 150, fatG: 60, carbG: 260 };
const B = { calories: 1900, proteinG: 143, fatG: 42, carbG: 238, proteinPct: 30, fatPct: 20, carbPct: 50 };
const NO_SPLIT = { proteinPct: null, fatPct: null, carbPct: null };

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  // 13:00Z: still 06-10 in UTC, already 06-11 in Kiritimati (UTC+14).
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-10T13:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

describe("GET /api/v1/nutrition-targets/history", () => {
  it("returns 401 without a user", async () => {
    expect((await call(routes.history, PATH)).status).toBe(401);
  });

  it("lists only the caller's sets, newest effective date first, with today in the owner's time zone", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "Pacific/Kiritimati" });
    await db.insert(nutritionTargets).values({ ownerId: owner, effectiveFrom: "2026-01-01", ...A });
    await db.insert(nutritionTargets).values({ ownerId: owner, effectiveFrom: "2026-03-01", ...B });
    const other = await createOwner();
    await db.insert(nutritionTargets).values({ ownerId: other, effectiveFrom: "2026-02-01", ...A });

    const res = await call(routes.history, PATH, { owner });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      today: "2026-06-11",
      ageYears: null,
      items: [
        { id: expect.any(String), effectiveFrom: "2026-03-01", ...B, version: 1 },
        { id: expect.any(String), effectiveFrom: "2026-01-01", ...A, ...NO_SPLIT, version: 1 },
      ],
    });
  });

  it("is an empty list when no set was ever saved", async () => {
    const owner = await createOwner();
    const res = await call(routes.history, PATH, { owner });
    expect(res.json).toEqual({ today: "2026-06-10", ageYears: null, items: [] });
  });

  // The editor's reference line follows the DRIs age band (DESIGN-7): the age is counted on the owner's today.
  it.each([
    ["Pacific/Kiritimati", 50],
    ["UTC", 49],
  ])("counts the age on the owner's today (%s: the 50th birthday is %s)", async (timezone, age) => {
    const owner = await createOwner();
    // 06-11 is the birthday: already reached in Kiritimati (06-11), not yet in UTC (06-10).
    await db.insert(profiles).values({ ownerId: owner, timezone, birthDate: "1976-06-11" });
    const res = await call(routes.history, PATH, { owner });
    expect(res.json).toMatchObject({ ageYears: age });
  });
});
