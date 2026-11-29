import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { nutritionTrendRoutes } from "@/server/aggregates/nutrition-trend";
import { closeAllDbClients } from "@/server/db/client";
import { foodEntries, nutritionTargets, profiles } from "@/server/db/schema";
import type { NutritionTrend } from "@/shared/nutrition-trend";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = nutritionTrendRoutes(testAuth);
const PATH = "/api/v1/food-days/trend";

/** 2026-06-10T20:00Z: still 06-10 in UTC, already 06-11 in Tokyo. */
const NOW = new Date("2026-06-10T20:00:00Z");

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

type Values = { calories: number | null; proteinG: number | null; fatG: number | null; carbG: number | null };

async function entry(ownerId: string, localDate: string, values: Values, meal: "breakfast" | "lunch" | "dinner" | "snack" = "lunch") {
  await db.insert(foodEntries).values({ ownerId, localDate, meal, nameSnapshot: "food", unitSnapshot: "g", quantity: 100, ...values });
}

async function target(ownerId: string, effectiveFrom: string, calories: number, proteinG = 100, fatG = 50, carbG = 250) {
  await db.insert(nutritionTargets).values({ ownerId, effectiveFrom, calories, proteinG, fatG, carbG });
}

async function trend(owner: string, query = ""): Promise<{ status: number; body: NutritionTrend }> {
  const res = await call(routes.GET, `${PATH}${query}`, { owner });
  return { status: res.status, body: res.json as unknown as NutritionTrend };
}

const full = (calories: number, proteinG: number, fatG: number, carbG: number): Values => ({ calories, proteinG, fatG, carbG });

describe("GET /food-days/trend — 日別カロリー・PFC と当時の目標 (spec 7.6, 7.7)", () => {
  it("sums each day's entries, oldest first, with the target set in force that day", async () => {
    const owner = await createOwner();
    await target(owner, "2026-04-01", 1800, 90, 40, 200);
    await target(owner, "2026-05-05", 2200, 120, 60, 280);
    await entry(owner, "2026-05-03", full(500.5, 20.25, 10, 60), "breakfast");
    await entry(owner, "2026-05-03", full(700.25, 30.5, 20.125, 90), "dinner");
    await entry(owner, "2026-05-05", full(900, 40, 30, 100));
    await entry(owner, "2026-05-10", full(1000, 50, 35, 120));

    const { status, body } = await trend(owner, "?from=2026-05-01&to=2026-05-20");
    expect(status).toBe(200);
    expect(body.from).toBe("2026-05-01");
    expect(body.to).toBe("2026-05-20");
    expect(body.days).toEqual([
      {
        date: "2026-05-03",
        totals: {
          calories: { value: 1200.75, complete: true },
          proteinG: { value: 50.75, complete: true },
          fatG: { value: 30.125, complete: true },
          carbG: { value: 150, complete: true },
        },
        // Before 05-05 the set of 04-01 was in force (spec 7.6: past days use the target in force at the time).
        target: { calories: 1800, proteinG: 90, fatG: 40, carbG: 200 },
      },
      {
        date: "2026-05-05",
        totals: {
          calories: { value: 900, complete: true },
          proteinG: { value: 40, complete: true },
          fatG: { value: 30, complete: true },
          carbG: { value: 100, complete: true },
        },
        // The set starts on its effective date itself.
        target: { calories: 2200, proteinG: 120, fatG: 60, carbG: 280 },
      },
      {
        date: "2026-05-10",
        totals: {
          calories: { value: 1000, complete: true },
          proteinG: { value: 50, complete: true },
          fatG: { value: 35, complete: true },
          carbG: { value: 120, complete: true },
        },
        target: { calories: 2200, proteinG: 120, fatG: 60, carbG: 280 },
      },
    ]);
    // The line: the set in force on `from` (started before it) and the one starting inside the period.
    expect(body.targets).toEqual([
      { effectiveFrom: "2026-04-01", calories: 1800, proteinG: 90, fatG: 40, carbG: 200 },
      { effectiveFrom: "2026-05-05", calories: 2200, proteinG: 120, fatG: 60, carbG: 280 },
    ]);
  });

  it("adds only the known values of a day with a missing nutrient and says so (判明分のみ, never 0)", async () => {
    const owner = await createOwner();
    await entry(owner, "2026-05-03", full(400, 20, 10, 50));
    await entry(owner, "2026-05-03", { calories: 300, proteinG: null, fatG: 5, carbG: null });
    await entry(owner, "2026-05-04", { calories: null, proteinG: null, fatG: null, carbG: null });

    const { body } = await trend(owner, "?from=2026-05-01&to=2026-05-10");
    expect(body.days[0]!.totals).toEqual({
      calories: { value: 700, complete: true },
      proteinG: { value: 20, complete: false },
      fatG: { value: 15, complete: true },
      carbG: { value: 50, complete: false },
    });
    // A day whose entries all lack the value: nothing known (null, "No data"), never 0.
    expect(body.days[1]!.totals.calories).toEqual({ value: null, complete: false });
    expect(body.days[1]!.totals.carbG).toEqual({ value: null, complete: false });
    expect(body.days[1]!.target).toBeNull();
    expect(body.targets).toEqual([]);
  });

  it("keeps to the period's days and leaves out sets that start after it", async () => {
    const owner = await createOwner();
    await target(owner, "2026-05-21", 2000);
    await entry(owner, "2026-04-30", full(100, 1, 1, 1));
    await entry(owner, "2026-05-01", full(200, 1, 1, 1));
    await entry(owner, "2026-05-20", full(300, 1, 1, 1));
    await entry(owner, "2026-05-21", full(400, 1, 1, 1));

    const { body } = await trend(owner, "?from=2026-05-01&to=2026-05-20");
    expect(body.days.map((d) => [d.date, d.totals.calories.value])).toEqual([
      ["2026-05-01", 200],
      ["2026-05-20", 300],
    ]);
    expect(body.targets).toEqual([]);
    expect(body.days.every((d) => d.target === null)).toBe(true);
  });

  it("only reads the caller's entries and sets", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    // The other user's rows match every condition but the owner.
    // Sets on or before `from` (the one in force on `from`) and inside the period (the later ones).
    await target(other, "2026-04-20", 3000);
    await target(other, "2026-05-05", 3100);
    await entry(other, "2026-05-03", full(999, 9, 9, 9));
    await entry(owner, "2026-05-03", full(100, 1, 1, 1));
    await entry(owner, "2026-05-06", full(200, 1, 1, 1));

    const { body } = await trend(owner, "?from=2026-05-01&to=2026-05-10");
    expect(body.days.map((d) => [d.date, d.totals.calories.value, d.target])).toEqual([
      ["2026-05-03", 100, null],
      ["2026-05-06", 200, null],
    ]);
    expect(body.targets).toEqual([]);
  });

  it("defaults to the 30 days ending today in the owner's time zone", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "Asia/Tokyo" });
    await entry(owner, "2026-06-11", full(100, 1, 1, 1));
    await entry(owner, "2026-05-12", full(200, 1, 1, 1));
    await entry(owner, "2026-05-13", full(300, 1, 1, 1));

    const { body } = await trend(owner);
    expect(body.to).toBe("2026-06-11");
    expect(body.from).toBe("2026-05-13");
    expect(body.days.map((d) => d.date)).toEqual(["2026-05-13", "2026-06-11"]);
  });

  it("refuses a reversed, too long or malformed period with 422", async () => {
    const owner = await createOwner();
    expect((await trend(owner, "?from=2016-01-01&to=2026-01-07")).status).toBe(200);
    expect((await trend(owner, "?from=2016-01-01&to=2026-01-08")).status).toBe(422);
    expect((await trend(owner, "?from=2026-05-02&to=2026-05-01")).status).toBe(422);
    expect((await trend(owner, "?from=2026-02-30")).status).toBe(422);
    expect((await trend(owner, "?to=yesterday")).status).toBe(422);
  });

  it("needs a session", async () => {
    const res = await call(routes.GET, PATH);
    expect(res.status).toBe(401);
  });
});
