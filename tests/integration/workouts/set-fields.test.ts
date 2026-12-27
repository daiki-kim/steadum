import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import type { WorkoutSession } from "@/server/workouts";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { createOwner } from "../http/support";
import { addEntry, addSetTo, api, db, startEmpty } from "./support";

/**
 * Spec 6.2 (common fields): RPE, RIR, a subjective intensity and a note are not handled
 * per set in the first release. The set API refuses each of them by name (422
 * on the body, the message naming the key), on create and on update, and
 * stores nothing (GAP-2).
 */

const BENCH = catalogId("exercise", "barbell-bench-press");
const PULL_UP = catalogId("exercise", "pull-up");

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

/** The names a client might use for each of the four (spec 6.2: subjective intensity, RPE, RIR, note). */
const NOT_PER_SET: [string, unknown][] = [
  ["rpe", 8],
  ["rir", 2],
  ["intensity", 7],
  ["subjectiveIntensity", "hard"],
  ["note", "フォームが崩れた"],
  ["memo", "フォームが崩れた"],
];

async function setup() {
  const owner = await createOwner();
  const session = await startEmpty(owner);
  const weighted = await addEntry(owner, session.id, BENCH);
  const bodyweight = await addEntry(owner, session.id, PULL_UP);
  const set = await addSetTo(owner, session.id, weighted.id, { kind: "working", weightKg: 60, reps: 8 });
  return { owner, session, weighted, bodyweight, set };
}

const refusedByName = (response: { status: number; json?: unknown }, key: string) => {
  expect(response.status, key).toBe(422);
  const error = (response.json as { error: { code: string; fields: Record<string, string> } }).error;
  expect(error.code, key).toBe("validation_failed");
  expect(Object.keys(error.fields), key).toEqual(["_root"]);
  expect(error.fields._root, key).toContain(`"${key}"`);
};

describe("sets refuse RPE, RIR, subjective intensity and notes (spec 6.2)", () => {
  it.each(NOT_PER_SET)("creating a set with %s is 422 naming it, and no set is added", async (key, value) => {
    const { owner, session, weighted, bodyweight } = await setup();
    refusedByName(await api.addSet(owner, session.id, weighted.id, { kind: "working", weightKg: 60, reps: 8, [key]: value }), key);
    refusedByName(await api.addSet(owner, session.id, bodyweight.id, { kind: "working", reps: 8, [key]: value }), key);
    const current = (await api.get(owner, session.id)).json as unknown as WorkoutSession;
    expect(current.exercises.map((entry) => entry.sets.length)).toEqual([1, 0]);
  });

  it.each(NOT_PER_SET)("updating a set with %s is 422 naming it, and the set is unchanged (no other field of the body is saved)", async (key, value) => {
    const { owner, session, weighted, set } = await setup();
    refusedByName(await api.patchSet(owner, session.id, weighted.id, set.id, { version: set.version, reps: 10, [key]: value }), key);
    const [row] = await db.select().from(workoutSets).where(eq(workoutSets.id, set.id));
    expect(row).toMatchObject({ reps: 8, version: set.version });
  });

  it("a set's representation has none of them", async () => {
    const { set } = await setup();
    expect(Object.keys(set).sort()).toEqual(["addedWeightKg", "assistanceWeightKg", "distanceM", "durationSeconds", "id", "kind", "reps", "version", "weightKg"]);
  });
});
