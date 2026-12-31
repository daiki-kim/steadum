import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { findOrCreateUser } from "@/server/auth/users";
import { closeAllDbClients } from "@/server/db/client";
import { foodEntries, onboardingStates } from "@/server/db/schema";
import { onboardingRoutes, readOnboarding } from "@/server/onboarding";
import { HINT_AREAS } from "@/shared/onboarding";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { createFood, expectConstraintViolation } from "../db/fixtures";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = onboardingRoutes(testAuth);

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

/** A user as the first sign-up leaves them (findOrCreateUser). */
async function signedUp(): Promise<string> {
  const user = await db.transaction((tx) => findOrCreateUser(tx, { sub: `sub-${randomUUID()}` }));
  return user.id;
}

async function rowOf(owner: string) {
  const [row] = await db.select().from(onboardingStates).where(eq(onboardingStates.ownerId, owner));
  return row;
}

/** Ends the intro; a body without a `round` is sent for the round the caller is shown now, as the gate does. */
const endIntro = async (owner: string, body: Record<string, unknown>, key = randomUUID()) =>
  call(routes.intro.POST, "/api/v1/onboarding/intro", {
    method: "POST",
    owner,
    key,
    body: "round" in body ? body : { ...body, round: (await readOnboarding(db, owner)).round },
  });
const dismiss = (owner: string, body: unknown, key = randomUUID()) =>
  call(routes.hints.POST, "/api/v1/onboarding/hints", { method: "POST", owner, key, body });
const replay = (owner: string, key = randomUUID()) => call(routes.replay.POST, "/api/v1/onboarding/replay", { method: "POST", owner, key });

describe("the first sign-up (spec 4.5)", () => {
  it("leaves the intro pending and every area's hint to show", async () => {
    const owner = await signedUp();
    expect(await readOnboarding(db, owner)).toEqual({
      introPending: true,
      hints: [...HINT_AREAS],
      round: expect.any(String),
      focus: null,
      firstRecords: { workouts: false, meals: false },
    });
  });

  it("does not start it again when the same account signs in later", async () => {
    const sub = `sub-${randomUUID()}`;
    const { id } = await db.transaction((tx) => findOrCreateUser(tx, { sub }));
    expect((await endIntro(id, { outcome: "skipped" })).status).toBe(200);
    expect((await dismiss(id, { area: "meals" })).status).toBe(200);

    const again = await db.transaction((tx) => findOrCreateUser(tx, { sub }));

    expect(again.id).toBe(id);
    expect(await readOnboarding(db, id)).toMatchObject({ introPending: false, hints: ["today", "workouts", "progress"] });
  });

  it("shows nothing to an account that has no onboarding row (made before onboarding existed)", async () => {
    const owner = await createOwner();
    expect(await readOnboarding(db, owner)).toEqual({ introPending: false, hints: [], round: "none", focus: null, firstRecords: null });
  });
});

describe("POST /api/v1/onboarding/intro", () => {
  for (const outcome of ["completed", "skipped"] as const) {
    it(`ends the intro as ${outcome}; it is not shown again on any device`, async () => {
      const owner = await signedUp();
      const response = await endIntro(owner, { outcome });
      expect(response.status, response.text).toBe(200);
      expect(response.json).toMatchObject({ introPending: false, hints: [...HINT_AREAS] });
      expect((await rowOf(owner))?.intro).toBe(outcome);
      expect((await readOnboarding(db, owner)).introPending).toBe(false);
    });
  }

  it("changes only the caller's row", async () => {
    const owner = await signedUp();
    const other = await signedUp();
    await endIntro(owner, { outcome: "completed" });
    expect((await rowOf(other))?.intro).toBe("pending");
  });

  it("refuses an unknown outcome with a 422 on the field", async () => {
    const owner = await signedUp();
    for (const outcome of ["pending", "done", 1, null]) {
      const response = await endIntro(owner, { outcome });
      expect(response.status, String(outcome)).toBe(422);
      expect(response.json).toMatchObject({ error: { code: "validation_failed", fields: { outcome: expect.any(String) } } });
    }
    expect((await rowOf(owner))?.intro).toBe("pending");
  });

  it("ignores an ending sent for an earlier round: the replayed intro stays pending", async () => {
    const owner = await signedUp();
    const shown = (await readOnboarding(db, owner)).round;
    // A replay on another device starts a new round before an offline skip of the first one arrives.
    await replay(owner);
    const fresh = await readOnboarding(db, owner);

    const response = await endIntro(owner, { outcome: "skipped", round: shown });

    expect(response.status, response.text).toBe(200);
    expect(response.json).toEqual(fresh);
    expect(await rowOf(owner)).toMatchObject({ intro: "pending" });
    expect((await endIntro(owner, { outcome: "skipped", round: fresh.round })).json).toMatchObject({ introPending: false });
  });

  it("refuses an ending without the round it was shown for", async () => {
    const owner = await signedUp();
    for (const round of [undefined, "", 1, "x".repeat(65)]) {
      const response = await endIntro(owner, { outcome: "completed", round });
      expect(response.status, String(round)).toBe(422);
      expect(response.json).toMatchObject({ error: { code: "validation_failed", fields: { round: expect.any(String) } } });
    }
    expect(await rowOf(owner)).toMatchObject({ intro: "pending" });
  });

  it("starts nothing for an account without a row: the answer is the empty view", async () => {
    const owner = await createOwner();
    const response = await endIntro(owner, { outcome: "completed" });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ introPending: false, hints: [], round: "none", focus: null, firstRecords: null });
    expect(await rowOf(owner)).toBeUndefined();
  });

  it("is 401 without a user and needs an Idempotency-Key", async () => {
    expect((await call(routes.intro.POST, "/api/v1/onboarding/intro", { method: "POST", key: randomUUID(), body: { outcome: "completed" } })).status).toBe(401);
    const owner = await signedUp();
    expect((await call(routes.intro.POST, "/api/v1/onboarding/intro", { method: "POST", owner, body: { outcome: "completed" } })).status).toBe(400);
  });
});

describe("GET /api/v1/onboarding (ONB-7: Today's card reads it again)", () => {
  const read = (owner?: string) => call(routes.view.GET, "/api/v1/onboarding", { method: "GET", ...(owner ? { owner } : {}) });

  async function mealOf(owner: string) {
    const food = await createFood(db, owner);
    await db.insert(foodEntries).values({
      ownerId: owner,
      foodId: food.id,
      localDate: "2026-06-15",
      meal: "snack",
      nameSnapshot: food.name,
      unitSnapshot: "g",
      quantity: 100,
      calories: 100,
      proteinG: 10,
      fatG: 5,
      carbG: 3,
    });
  }

  it("answers the caller's view as it stands now: a record made since the page load shows in the pair", async () => {
    const owner = await signedUp();
    const other = await signedUp();
    await endIntro(owner, { outcome: "completed", focus: "meals" });
    expect((await read(owner)).json).toMatchObject({ focus: "meals", firstRecords: { workouts: false, meals: false } });
    // Another user's record never counts.
    await mealOf(other);
    expect((await read(owner)).json).toMatchObject({ firstRecords: { workouts: false, meals: false } });
    await mealOf(owner);
    const response = await read(owner);
    expect(response.status, response.text).toBe(200);
    expect(response.json).toEqual({ ...(await readOnboarding(db, owner)), firstRecords: { workouts: false, meals: true } });
  });

  it("gives no pair once the today hint is dismissed, and the empty view to an account without a row", async () => {
    const owner = await signedUp();
    await mealOf(owner);
    await dismiss(owner, { area: "today" });
    expect((await read(owner)).json).toMatchObject({ hints: ["workouts", "meals", "progress"], firstRecords: null });
    expect((await read(await createOwner())).json).toEqual({ introPending: false, hints: [], round: "none", focus: null, firstRecords: null });
  });

  it("is 401 without a user and writes nothing", async () => {
    expect((await read()).status).toBe(401);
    const owner = await signedUp();
    const before = await rowOf(owner);
    await read(owner);
    expect(await rowOf(owner)).toEqual(before);
  });
});

describe("POST /api/v1/onboarding/hints", () => {
  it("dismisses one area's hint for good, once however often it is sent", async () => {
    const owner = await signedUp();
    expect((await dismiss(owner, { area: "workouts" })).status).toBe(200);
    const again = await dismiss(owner, { area: "workouts" });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ hints: ["today", "meals", "progress"] });
    expect((await rowOf(owner))?.dismissedHints).toEqual(["workouts"]);
  });

  it("changes only the caller's row", async () => {
    const owner = await signedUp();
    const other = await signedUp();
    await dismiss(owner, { area: "today" });
    expect((await rowOf(other))?.dismissedHints).toEqual([]);
  });

  it("refuses an area without a hint (Settings) or not an area at all", async () => {
    const owner = await signedUp();
    for (const area of ["settings", "admin", "", 3, null]) {
      const response = await dismiss(owner, { area });
      expect(response.status, String(area)).toBe(422);
      expect(response.json).toMatchObject({ error: { fields: { area: expect.any(String) } } });
    }
    expect((await rowOf(owner))?.dismissedHints).toEqual([]);
  });

  it("writes no row for an account without one (it never shows hints)", async () => {
    const owner = await createOwner();
    expect((await dismiss(owner, { area: "today" })).json).toEqual({ introPending: false, hints: [], round: "none", focus: null, firstRecords: null });
    expect(await rowOf(owner)).toBeUndefined();
  });
});

describe("POST /api/v1/onboarding/replay (spec 4.5, 12.1)", () => {
  it("shows the intro again and every hint again, as a new round", async () => {
    const owner = await signedUp();
    const before = await readOnboarding(db, owner);
    await endIntro(owner, { outcome: "completed" });
    for (const area of HINT_AREAS) await dismiss(owner, { area });

    const response = await replay(owner);

    expect(response.status, response.text).toBe(200);
    expect(response.json).toEqual({
      introPending: true,
      hints: [...HINT_AREAS],
      round: expect.any(String),
      focus: null,
      firstRecords: { workouts: false, meals: false },
    });
    expect(response.json?.round).not.toBe(before.round);
    expect(await readOnboarding(db, owner)).toEqual(response.json);
  });

  it("gives an account made before onboarding its first round", async () => {
    const owner = await createOwner();
    const response = await replay(owner);
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ introPending: true, hints: [...HINT_AREAS] });
  });

  it("leaves other users' rows alone", async () => {
    const owner = await signedUp();
    const other = await signedUp();
    await endIntro(other, { outcome: "skipped" });
    await dismiss(other, { area: "meals" });
    await replay(owner);
    expect(await rowOf(other)).toMatchObject({ intro: "skipped", dismissedHints: ["meals"] });
  });
});

describe("the onboarding_states constraints", () => {
  it("refuses an unknown intro state and an unknown hint area", async () => {
    const owner = await signedUp();
    await expectConstraintViolation(() => db.execute(sql`UPDATE onboarding_states SET intro = 'later' WHERE owner_id = ${owner}`), "onboarding_intro_valid", "23514");
    await expectConstraintViolation(
      () => db.execute(sql`UPDATE onboarding_states SET dismissed_hints = ARRAY['today', 'settings'] WHERE owner_id = ${owner}`),
      "onboarding_dismissed_hints_valid",
      "23514",
    );
  });
});
