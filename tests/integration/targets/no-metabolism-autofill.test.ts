import { randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { bodyRecordRoutes } from "@/server/body";
import { closeAllDbClients } from "@/server/db/client";
import { nutritionTargets, profiles } from "@/server/db/schema";
import { profileRoutes } from "@/server/profile";
import { nutritionTargetRoutes } from "@/server/targets";
import { computeMetabolism } from "@/shared/metabolism";
import type { Profile } from "@/shared/profile";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * Spec 10-6 (GAP-3): BMR and TDEE are reference values only; they are never
 * written into the daily nutrition targets. Every input BMR/TDEE is computed
 * from (the profile's height, birth date, sex, activity factor and the newest
 * body composition weight) is changed through the real routes, BMR/TDEE are computed from
 * what the API then returns, and `nutrition_targets` is compared row for row
 * (values, version, timestamps) with what it held before.
 */

const db = getTestDb();
const profile = profileRoutes(testAuth);
const body = bodyRecordRoutes(testAuth);
const targets = nutritionTargetRoutes(testAuth);

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

async function targetRows(owner: string) {
  return db.select().from(nutritionTargets).where(eq(nutritionTargets.ownerId, owner)).orderBy(asc(nutritionTargets.effectiveFrom));
}

async function patchProfile(owner: string, values: Record<string, unknown>) {
  const current = (await call(profile.GET, "/api/v1/profile", { owner })).json as unknown as Profile;
  const res = await call(profile.PATCH, "/api/v1/profile", { method: "PATCH", owner, key: randomUUID(), body: { ...values, version: current.version } });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as unknown as Profile;
}

async function putWeight(owner: string, date: string, weightKg: number) {
  const current = await call(body.item.GET, `/api/v1/body-records/${date}`, { owner, params: { date } });
  const version = current.status === 200 ? (current.json as unknown as { version: number }).version : null;
  const res = await call(body.item.PUT, `/api/v1/body-records/${date}`, {
    method: "PUT",
    owner,
    key: randomUUID(),
    params: { date },
    body: { weightKg, bodyFatPercent: null, version },
  });
  expect([200, 201]).toContain(res.status);
}

/** BMR/TDEE the way the settings screen computes them: the profile plus the newest body composition weight, both from the API. */
async function metabolismOf(owner: string, today: string) {
  const p = (await call(profile.GET, "/api/v1/profile", { owner })).json as unknown as Profile;
  const latest = (await call(body.list.GET, "/api/v1/body-records?limit=1", { owner })).json as unknown as { items: { weightKg: number }[] };
  return computeMetabolism({
    weightKg: latest.items[0]?.weightKg ?? null,
    heightCm: p.heightCm,
    birthDate: p.birthDate,
    bmrSex: p.bmrSex,
    activityFactor: p.activityFactor,
    today,
  });
}

describe("BMR/TDEE never feed the daily nutrition targets (spec 10-6)", () => {
  it("changing every BMR/TDEE input leaves the owner's targets exactly as they were", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner });
    await db.insert(nutritionTargets).values([
      { ownerId: owner, effectiveFrom: "2026-05-01", calories: 1800, proteinG: 120, fatG: 50, carbG: 200 },
      { ownerId: owner, effectiveFrom: "2026-06-01", calories: 2000, proteinG: 130, fatG: 55, carbG: 230 },
    ]);
    const before = await targetRows(owner);

    await patchProfile(owner, { heightCm: 172, birthDate: "1990-04-01", bmrSex: "male", activityFactor: 1.55 });
    await putWeight(owner, "2026-06-05", 72);
    const first = await metabolismOf(owner, "2026-06-10");
    // The values are really calculated (not skipped for a missing input).
    expect(first).toMatchObject({ bmr: 1620, tdee: 2511, missing: [] });

    await patchProfile(owner, { heightCm: 160, bmrSex: "female", activityFactor: 1.9, birthDate: "1980-01-15" });
    await putWeight(owner, "2026-06-05", 60);
    await putWeight(owner, "2026-06-08", 58);
    const second = await metabolismOf(owner, "2026-06-10");
    expect(second.bmr).not.toBe(first.bmr);
    expect(second.tdee).not.toBe(first.tdee);
    expect(second.tdee).toBeGreaterThan(0);

    expect(await targetRows(owner)).toEqual(before);
    const inForce = await call(targets.GET, "/api/v1/nutrition-targets?date=2026-06-10", { owner });
    expect(inForce.json).toMatchObject({ target: { calories: 2000, proteinG: 130, fatG: 55, carbG: 230 } });
    expect((inForce.json as unknown as { target: { calories: number } }).target.calories).not.toBe(second.tdee);
  });

  it("an owner without targets still has none after every input is set (no target is created from TDEE)", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner });
    await patchProfile(owner, { heightCm: 180, birthDate: "1995-02-28", bmrSex: "male", activityFactor: 1.2 });
    await putWeight(owner, "2026-06-01", 80);
    expect((await metabolismOf(owner, "2026-06-10")).tdee).toBeGreaterThan(0);

    expect(await targetRows(owner)).toEqual([]);
    const history = await call(targets.history, "/api/v1/nutrition-targets/history", { owner });
    expect(history.status).toBe(200);
    expect((history.json as unknown as { items: unknown[] }).items).toEqual([]);
  });
});
