import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { exercises, profiles, users, workoutSessionExercises, workoutSessions, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { updateExercise } from "@/server/exercises";
import { addExercise, addSet, removeSet, startSession, updateSession, type SessionExercise, type WorkoutSession, type WorkoutSet } from "@/server/workouts";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner } from "../http/support";
import { addEntry, addSetTo, api, createCustomExercise, createTemplate, db, PATH, race, routes, startEmpty } from "./support";

const BENCH = catalogId("exercise", "barbell-bench-press");
const DB_BENCH = catalogId("exercise", "dumbbell-bench-press");
const PULL_UP = catalogId("exercise", "pull-up");
const SQUAT = catalogId("exercise", "barbell-back-squat");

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

const asSession = (response: { json?: unknown }) => response.json as unknown as WorkoutSession;
const asEntry = (response: { json?: unknown }) => response.json as unknown as SessionExercise;
const asSet = (response: { json?: unknown }) => response.json as unknown as WorkoutSet;

async function sessionRow(id: string) {
  const [row] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, id));
  return row;
}

async function sessionCount(owner: string) {
  const rows = await db.select().from(workoutSessions).where(eq(workoutSessions.ownerId, owner));
  return rows.length;
}

/** A session of `owner` with one bench press entry and one recorded working set. */
async function sessionWithSet(owner: string) {
  const session = await startEmpty(owner);
  const entry = await addEntry(owner, session.id, BENCH);
  const set = await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 8 });
  return { session, entry, set };
}

describe("POST /api/v1/workout-sessions (start)", () => {
  it("starts an empty active session (version 1, no end, no duration)", async () => {
    const owner = await createOwner();
    const before = Date.now();
    const response = await api.start(owner);
    expect(response.status).toBe(201);
    const session = asSession(response);
    expect(session).toMatchObject({
      templateId: null,
      name: "",
      note: "",
      status: "active",
      endedAt: null,
      durationSeconds: null,
      exercises: [],
      version: 1,
    });
    expect(Date.parse(session.startedAt)).toBeGreaterThanOrEqual(before - 5_000);
    expect(await sessionRow(session.id)).toMatchObject({ ownerId: owner, status: "active" });
  });

  it("accepts a name and refuses unknown keys", async () => {
    const owner = await createOwner();
    expect(asSession(await api.start(owner, { name: "  朝トレ  " })).name).toBe("朝トレ");
    const other = await createOwner();
    for (const extra of [{ status: "completed" }, { startedAt: "2026-01-01T00:00:00Z" }, { version: 1 }, { ownerId: other }]) {
      expect((await api.start(other, extra)).status).toBe(422);
    }
    expect(await sessionCount(other)).toBe(0);
  });

  it("from a template: snapshots its exercises in template order and takes its name", async () => {
    const owner = await createOwner();
    const mine = await createCustomExercise(owner, { name: "自作フライ", sideMultiplier: 2 });
    const template = await createTemplate(owner, "Push A", [SQUAT, mine.id, PULL_UP]);
    const response = await api.start(owner, { templateId: template.id });
    expect(response.status).toBe(201);
    const session = asSession(response);
    expect(session).toMatchObject({ templateId: template.id, name: "Push A" });
    expect(session.exercises.map((e) => [e.exerciseId, e.name, e.recordMode, e.sideMultiplier, e.sets])).toEqual([
      [SQUAT, "Barbell Back Squat", "weighted", 1, []],
      [mine.id, "自作フライ", "weighted", 2, []],
      [PULL_UP, "Pull-Up", "bodyweight", 1, []],
    ]);
    expect(session.exercises[0]).toMatchObject({ version: 1 });
    expect(session.exercises[0]).not.toHaveProperty("nameEn");

    // A later catalog edit does not change the snapshot.
    await db.update(exercises).set({ name: "改名" }).where(eq(exercises.id, mine.id));
    expect(asSession(await api.get(owner, session.id)).exercises[1]?.name).toBe("自作フライ");
  });

  it("an explicit name wins over the template's", async () => {
    const owner = await createOwner();
    const template = await createTemplate(owner, "Pull", [PULL_UP]);
    expect(asSession(await api.start(owner, { templateId: template.id, name: "今日の背中" })).name).toBe("今日の背中");
  });

  it("another owner's template is the same 404 as an unknown id, and starts nothing", async () => {
    const owner = await createOwner();
    const stranger = await createOwner();
    const theirs = await createTemplate(stranger, "Theirs", [BENCH]);
    const foreign = await api.start(owner, { templateId: theirs.id });
    const unknown = await api.start(owner, { templateId: crypto.randomUUID() });
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(await sessionCount(owner)).toBe(0);
  });

  it("with a session in progress: 409 active_session_exists carrying it, nothing created", async () => {
    const owner = await createOwner();
    const first = await startEmpty(owner, { name: "先" });
    const second = await api.start(owner, { name: "後" });
    expect(second.status).toBe(409);
    expect(second.json?.error.code).toBe("active_session_exists");
    expect(second.json?.error.current).toMatchObject({ id: first.id, name: "先", status: "active" });
    expect(await sessionCount(owner)).toBe(1);
  });

  it("another owner's active session does not block a start", async () => {
    const owner = await createOwner();
    await startEmpty(await createOwner());
    expect((await api.start(owner)).status).toBe(201);
  });

  it("can start again once the session is completed or deleted", async () => {
    const owner = await createOwner();
    const { session } = await sessionWithSet(owner);
    expect((await api.patch(owner, session.id, { version: 1, status: "completed" })).status).toBe(200);
    const next = await startEmpty(owner);
    expect((await api.remove(owner, next.id)).status).toBe(204);
    expect((await api.start(owner)).status).toBe(201);
  });

  it("replays the same start for the same Idempotency-Key instead of answering 409", async () => {
    const owner = await createOwner();
    const key = crypto.randomUUID();
    const first = await api.start(owner, {}, key);
    const again = await api.start(owner, {}, key);
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(asSession(again).id).toBe(asSession(first).id);
  });

  it("a concurrent start that loses the one-active unique index is a 409 with the winner, not a 500", async () => {
    const owner = await createOwner();
    const outcome = await race(
      (tx) => tx.insert(workoutSessions).values({ ownerId: owner, name: "勝者", status: "active", startedAt: new Date() }),
      (tx) => startSession(tx, owner, {}),
    );
    expect(outcome.error).toMatchObject({ status: 409, code: "active_session_exists" });
    expect((outcome.error as { current: WorkoutSession }).current).toMatchObject({ name: "勝者" });
    expect(await sessionCount(owner)).toBe(1);
  });
});

describe("GET /api/v1/workout-sessions/active and /[id]", () => {
  it("returns null with nothing in progress, then the session in progress with its exercises and sets", async () => {
    const owner = await createOwner();
    expect((await api.active(owner)).json).toEqual({ session: null });
    const { session, entry, set } = await sessionWithSet(owner);
    // Another owner's active session is never returned.
    await startEmpty(await createOwner());
    const active = (await api.active(owner)).json as unknown as { session: WorkoutSession };
    expect(active.session.id).toBe(session.id);
    expect(active.session.exercises).toEqual([{ ...entry, sets: [set] }]);
  });

  it("does not return a completed session as in progress", async () => {
    const owner = await createOwner();
    const { session } = await sessionWithSet(owner);
    await api.patch(owner, session.id, { version: 1, status: "completed" });
    expect((await api.active(owner)).json).toEqual({ session: null });
  });

  it("GET /[id]: another owner's session is the same 404 as an unknown or malformed id", async () => {
    const owner = await createOwner();
    const theirs = await startEmpty(await createOwner());
    const foreign = await api.get(owner, theirs.id);
    const unknown = await api.get(owner, crypto.randomUUID());
    const malformed = await api.get(owner, "not-a-uuid");
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(malformed.text).toBe(unknown.text);
  });
});

describe("GET /api/v1/workout-sessions?date= (owner's time zone)", () => {
  async function insertSession(owner: string, startedAt: string, status: "active" | "completed" = "completed") {
    const [row] = await db
      .insert(workoutSessions)
      .values({
        ownerId: owner,
        name: startedAt,
        status,
        startedAt: new Date(startedAt),
        endedAt: status === "completed" ? new Date(Date.parse(startedAt) + 3_600_000) : null,
      })
      .returning();
    return row!;
  }

  it("lists the sessions started on that local date, in start order, by the profile's zone", async () => {
    const owner = await createOwner();
    await db.insert(profiles).values({ ownerId: owner, timezone: "America/Los_Angeles" });
    // 2026-03-10 in Los Angeles (UTC-7 after the DST switch on 03-08) is [07:00Z, next 07:00Z).
    const late = await insertSession(owner, "2026-03-11T06:59:00Z", "active");
    const early = await insertSession(owner, "2026-03-10T07:00:00Z");
    await insertSession(owner, "2026-03-10T06:59:59Z"); // 03-09 local
    await insertSession(owner, "2026-03-11T07:00:00Z"); // 03-11 local
    // Another owner's session on the same day is not listed.
    await insertSession(await createOwner(), "2026-03-10T12:00:00Z");

    const response = await api.list(owner, "?date=2026-03-10");
    expect(response.status).toBe(200);
    const items = (response.json as unknown as { items: WorkoutSession[] }).items;
    expect(items.map((s) => s.id)).toEqual([early.id, late.id]);
    expect(items[0]).toMatchObject({ status: "completed", durationSeconds: 3600 });
    expect(items[1]).toMatchObject({ status: "active", durationSeconds: null });
  });

  it("defaults to Asia/Tokyo without a profile", async () => {
    const owner = await createOwner();
    const tokyoMidnight = await insertSession(owner, "2026-03-09T15:00:00Z"); // 03-10 00:00 JST
    await insertSession(owner, "2026-03-09T14:59:59Z");
    const items = ((await api.list(owner, "?date=2026-03-10")).json as unknown as { items: WorkoutSession[] }).items;
    expect(items.map((s) => s.id)).toEqual([tokyoMidnight.id]);
  });

  it("requires a valid date", async () => {
    const owner = await createOwner();
    for (const query of ["", "?date=2026-02-30", "?date=20260310", "?date=2026-3-1"]) {
      const response = await api.list(owner, query);
      expect(response.status).toBe(422);
      expect(Object.keys(response.json?.error.fields ?? {})).toEqual(["date"]);
    }
  });
});

describe("session exercises", () => {
  it("appends exercises with a snapshot; the same exercise can be added more than once", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const first = await addEntry(owner, session.id, DB_BENCH);
    const again = await addEntry(owner, session.id, DB_BENCH);
    expect(first).toEqual({
      id: first.id,
      exerciseId: DB_BENCH,
      name: "Dumbbell Bench Press",
      recordMode: "weighted",
      sideMultiplier: 2,
      sets: [],
      version: 1,
    });
    expect(again.id).not.toBe(first.id);
    const rows = await db
      .select()
      .from(workoutSessionExercises)
      .where(eq(workoutSessionExercises.sessionId, session.id))
      .orderBy(asc(workoutSessionExercises.position));
    expect(rows.map((r) => [r.id, r.position, r.ownerId])).toEqual([
      [first.id, 0, owner],
      [again.id, 1, owner],
    ]);
  });

  it("also from a template: a duplicate can be added to a session started from it", async () => {
    const owner = await createOwner();
    const template = await createTemplate(owner, "Legs", [SQUAT]);
    const session = asSession(await api.start(owner, { templateId: template.id }));
    await addEntry(owner, session.id, SQUAT);
    expect(asSession(await api.get(owner, session.id)).exercises.map((e) => e.exerciseId)).toEqual([SQUAT, SQUAT]);
  });

  it("accepts own and archived exercises; another owner's exercise is the unknown-id 404", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const mine = await createCustomExercise(owner, { archivedAt: new Date() });
    expect((await api.addExercise(owner, session.id, mine.id)).status).toBe(201);

    const theirs = await createCustomExercise(await createOwner());
    const foreign = await api.addExercise(owner, session.id, theirs.id);
    const unknown = await api.addExercise(owner, session.id, crypto.randomUUID());
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(asSession(await api.get(owner, session.id)).exercises).toHaveLength(1);
  });

  it("another owner's session is the unknown-id 404 for adding exercises and sets", async () => {
    const owner = await createOwner();
    const stranger = await createOwner();
    const { session, entry } = await sessionWithSet(stranger);
    const unknown = await api.addExercise(owner, crypto.randomUUID(), BENCH);
    const foreignExercise = await api.addExercise(owner, session.id, BENCH);
    const foreignSet = await api.addSet(owner, session.id, entry.id, { weightKg: 1, reps: 1 });
    expect(foreignExercise.status).toBe(404);
    expect(foreignExercise.text).toBe(unknown.text);
    expect(foreignSet.status).toBe(404);
    expect(asSession(await api.get(stranger, session.id)).exercises).toHaveLength(1);
    expect(asSession(await api.get(stranger, session.id)).exercises[0]?.sets).toHaveLength(1);
  });

  it("an entry of another session of the same owner is 404 under the wrong session id", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    await api.patch(owner, session.id, { version: 1, status: "completed" });
    const other = await startEmpty(owner);
    expect((await api.addSet(owner, other.id, entry.id)).status).toBe(404);
    expect((await api.patchSet(owner, other.id, entry.id, set.id, { version: 1, reps: 1 })).status).toBe(404);
    expect((await api.removeSet(owner, other.id, entry.id, set.id)).status).toBe(404);
    expect((await api.removeExercise(owner, other.id, entry.id)).status).toBe(404);
    expect((await api.patchExercise(owner, other.id, entry.id, { version: 1, setOrder: [] })).status).toBe(404);
    expect(asSession(await api.get(owner, session.id)).exercises[0]?.sets).toHaveLength(1);
  });

  it("removes an exercise with its sets, leaving the others in order", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const a = await addEntry(owner, session.id, BENCH);
    const b = await addEntry(owner, session.id, SQUAT);
    const c = await addEntry(owner, session.id, PULL_UP);
    await addSetTo(owner, session.id, b.id, { weightKg: 100, reps: 5 });
    expect((await api.removeExercise(owner, session.id, b.id)).status).toBe(204);
    expect(asSession(await api.get(owner, session.id)).exercises.map((e) => e.id)).toEqual([a.id, c.id]);
    expect(await db.select().from(workoutSets).where(eq(workoutSets.sessionExerciseId, b.id))).toHaveLength(0);
    // Appending after a removal does not collide with a remaining position.
    const d = await addEntry(owner, session.id, BENCH);
    expect(asSession(await api.get(owner, session.id)).exercises.map((e) => e.id)).toEqual([a.id, c.id, d.id]);
    expect((await api.removeExercise(owner, session.id, b.id)).status).toBe(404);
  });

  it("reorders exercises with the session version (two-stage, no unique-position collision)", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const a = await addEntry(owner, session.id, BENCH);
    const b = await addEntry(owner, session.id, SQUAT);
    const c = await addEntry(owner, session.id, PULL_UP);
    const response = await api.patch(owner, session.id, { version: 1, exerciseOrder: [c.id, a.id, b.id] });
    expect(response.status).toBe(200);
    expect(asSession(response).exercises.map((e) => e.id)).toEqual([c.id, a.id, b.id]);
    expect(asSession(response).version).toBe(2);
    const rows = await db
      .select({ id: workoutSessionExercises.id, position: workoutSessionExercises.position })
      .from(workoutSessionExercises)
      .where(eq(workoutSessionExercises.sessionId, session.id))
      .orderBy(asc(workoutSessionExercises.position));
    expect(rows).toEqual([
      { id: c.id, position: 0 },
      { id: a.id, position: 1 },
      { id: b.id, position: 2 },
    ]);
  });

  it("a reorder that leaves out an exercise keeps it, after the listed ones", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const a = await addEntry(owner, session.id, BENCH);
    const b = await addEntry(owner, session.id, SQUAT);
    const c = await addEntry(owner, session.id, PULL_UP);
    const response = await api.patch(owner, session.id, { version: 1, exerciseOrder: [c.id, b.id] });
    expect(asSession(response).exercises.map((e) => e.id)).toEqual([c.id, b.id, a.id]);
  });

  it("a reorder naming an exercise of another session, or a repeated id, is 422 and changes nothing", async () => {
    const owner = await createOwner();
    const other = await sessionWithSet(owner);
    await api.patch(owner, other.session.id, { version: 1, status: "completed" });
    const session = await startEmpty(owner);
    const a = await addEntry(owner, session.id, BENCH);
    for (const exerciseOrder of [[other.entry.id, a.id], [a.id, a.id]]) {
      const response = await api.patch(owner, session.id, { version: 1, exerciseOrder });
      expect(response.status).toBe(422);
      expect(Object.keys(response.json?.error.fields ?? {})).toEqual(["exerciseOrder"]);
    }
    expect((await sessionRow(session.id))?.version).toBe(1);
  });

  it("another owner's rows in the same positions are untouched by a reorder", async () => {
    const owner = await createOwner();
    const stranger = await createOwner();
    const theirs = await startEmpty(stranger);
    const t1 = await addEntry(stranger, theirs.id, BENCH);
    const t2 = await addEntry(stranger, theirs.id, SQUAT);
    const session = await startEmpty(owner);
    const a = await addEntry(owner, session.id, BENCH);
    const b = await addEntry(owner, session.id, SQUAT);
    await api.patch(owner, session.id, { version: 1, exerciseOrder: [b.id, a.id] });
    expect(asSession(await api.get(stranger, theirs.id)).exercises.map((e) => e.id)).toEqual([t1.id, t2.id]);
  });

  it("snapshots under FOR KEY SHARE: an exercise edit committed while the add waited is the snapshot", async () => {
    const owner = await createOwner();
    const mine = await createCustomExercise(owner, { name: "旧名", recordMode: "weighted", sideMultiplier: 1 });
    const session = await startEmpty(owner);
    const outcome = await race(
      (tx) => updateExercise(tx, owner, mine.id, { version: 1, name: "新名", recordMode: "bodyweight", sideMultiplier: 2 }),
      (tx) => addExercise(tx, owner, session.id, { exerciseId: mine.id }),
    );
    expect(outcome.error).toBeUndefined();
    expect(outcome.value).toMatchObject({ name: "新名", recordMode: "bodyweight", sideMultiplier: 2 });
    expect(await db.select().from(exercises).where(eq(exercises.id, mine.id))).toMatchObject([
      { recordMode: "bodyweight", sideMultiplier: 2 },
    ]);
  });

  it("refuses more than 50 exercises in a session", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    await db.insert(workoutSessionExercises).values(
      Array.from({ length: 50 }, (_, position) => ({
        ownerId: owner,
        sessionId: session.id,
        position,
        exerciseId: BENCH,
        nameSnapshot: "ベンチ",
        recordModeSnapshot: "weighted" as const,
        sideMultiplierSnapshot: 1,
      })),
    );
    const response = await api.addExercise(owner, session.id, BENCH);
    expect(response.status).toBe(422);
    expect(Object.keys(response.json?.error.fields ?? {})).toEqual(["exerciseId"]);
  });
});

describe("sets", () => {
  it("adds an empty working set by default, and a set with values", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, BENCH);
    const empty = await addSetTo(owner, session.id, entry.id);
    expect(empty).toEqual({
      id: empty.id,
      kind: "working",
      weightKg: null,
      reps: null,
      addedWeightKg: null,
      assistanceWeightKg: null,
      durationSeconds: null,
      distanceM: null,
      version: 1,
    });
    const warmup = await addSetTo(owner, session.id, entry.id, { kind: "warmup", weightKg: 40.5, reps: 10 });
    expect(warmup).toMatchObject({ kind: "warmup", weightKg: 40.5, reps: 10 });
    expect(asSession(await api.get(owner, session.id)).exercises[0]?.sets.map((s) => s.id)).toEqual([empty.id, warmup.id]);
  });

  it("partially updates a set: omitted keys keep their value, null clears", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    const reps = await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, reps: 10 });
    expect(reps.status).toBe(200);
    expect(asSet(reps)).toMatchObject({ weightKg: 60, reps: 10, kind: "working", version: 2 });
    const cleared = await api.patchSet(owner, session.id, entry.id, set.id, { version: 2, weightKg: null });
    expect(asSet(cleared)).toMatchObject({ weightKg: null, reps: 10, version: 3 });
    const kind = await api.patchSet(owner, session.id, entry.id, set.id, { version: 3, kind: "warmup" });
    expect(asSet(kind)).toMatchObject({ weightKg: null, reps: 10, kind: "warmup", version: 4 });
  });

  it("each field saved as its own request chains on the set's version, never on the session's", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    const weight = asSet(await api.patchSet(owner, session.id, entry.id, set.id, { version: set.version, weightKg: 62.5 }));
    const reps = await api.patchSet(owner, session.id, entry.id, set.id, { version: weight.version, reps: 6 });
    expect(asSet(reps)).toMatchObject({ weightKg: 62.5, reps: 6, version: 3 });
    // Adding exercises / sets and editing sets left the session version alone,
    // so the session's own fields still save from the version first read.
    const renamed = await api.patch(owner, session.id, { version: session.version, name: "胸" });
    expect(renamed.status).toBe(200);
    expect(asSession(renamed).version).toBe(2);
  });

  it("a stale set version is 409 version_conflict with the latest set", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, reps: 9 });
    const stale = await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, reps: 7 });
    expect(stale.status).toBe(409);
    expect(stale.json?.error.code).toBe("version_conflict");
    expect(stale.json?.error.current).toMatchObject({ id: set.id, reps: 9, version: 2 });
  });

  it("validates values: ranges, gram precision, whole reps, unknown keys", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    const cases: [Record<string, unknown>, string][] = [
      [{ weightKg: -1 }, "weightKg"],
      [{ weightKg: 1000.5 }, "weightKg"],
      [{ weightKg: 60.1234 }, "weightKg"],
      [{ weightKg: "60" }, "weightKg"],
      [{ reps: 1.5 }, "reps"],
      [{ reps: -1 }, "reps"],
      [{ reps: 1001 }, "reps"],
      [{ kind: "drop" }, "kind"],
      [{ rpe: 8 }, "_root"],
    ];
    for (const [body, field] of cases) {
      const response = await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, ...body });
      expect(response.status, JSON.stringify(body)).toBe(422);
      expect(Object.keys(response.json?.error.fields ?? {}), JSON.stringify(body)).toEqual([field]);
    }
    expect(asSet(await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, weightKg: 1000, reps: 0 }))).toMatchObject({
      weightKg: 1000,
      reps: 0,
    });
    expect(asSet(await api.patchSet(owner, session.id, entry.id, set.id, { version: 2, weightKg: 1.125 }))).toMatchObject({ weightKg: 1.125 });
  });

  it("weighted exercises refuse added / assistance weight (422 on the field)", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    for (const field of ["addedWeightKg", "assistanceWeightKg"]) {
      const patched = await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, [field]: 10 });
      expect(patched.status).toBe(422);
      expect(Object.keys(patched.json?.error.fields ?? {})).toEqual([field]);
      const added = await api.addSet(owner, session.id, entry.id, { [field]: 10, reps: 5 });
      expect(added.status).toBe(422);
    }
  });

  describe("bodyweight exercises", () => {
    async function pullUpSet(owner: string, body: Record<string, unknown> = { reps: 8 }) {
      const session = await startEmpty(owner);
      const entry = await addEntry(owner, session.id, PULL_UP);
      const set = await addSetTo(owner, session.id, entry.id, body);
      return { session, entry, set };
    }

    it("record reps with an optional added or assistance weight", async () => {
      const owner = await createOwner();
      const { session, entry, set } = await pullUpSet(owner, { reps: 8, addedWeightKg: 10 });
      expect(set).toMatchObject({ reps: 8, addedWeightKg: 10, assistanceWeightKg: null, weightKg: null });
      const switched = await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, addedWeightKg: null, assistanceWeightKg: 15 });
      expect(asSet(switched)).toMatchObject({ addedWeightKg: null, assistanceWeightKg: 15 });
    });

    it("refuse a weight, and zero or negative added / assistance weight", async () => {
      const owner = await createOwner();
      const { session, entry, set } = await pullUpSet(owner);
      const cases: [Record<string, unknown>, string][] = [
        [{ weightKg: 60 }, "weightKg"],
        [{ addedWeightKg: 0 }, "addedWeightKg"],
        [{ assistanceWeightKg: -5 }, "assistanceWeightKg"],
      ];
      for (const [body, field] of cases) {
        const response = await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, ...body });
        expect(response.status, JSON.stringify(body)).toBe(422);
        expect(Object.keys(response.json?.error.fields ?? {})).toEqual([field]);
      }
    });

    it("refuse added and assistance weight together, also against the stored value", async () => {
      const owner = await createOwner();
      const { session, entry, set } = await pullUpSet(owner, { reps: 8, addedWeightKg: 10 });
      const together = await api.addSet(owner, session.id, entry.id, { reps: 5, addedWeightKg: 5, assistanceWeightKg: 5 });
      expect(together.status).toBe(422);
      expect(Object.keys(together.json?.error.fields ?? {}).sort()).toEqual(["addedWeightKg", "assistanceWeightKg"]);

      // The stored added weight is still set: sending only an assistance weight conflicts with it.
      const merged = await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, assistanceWeightKg: 15 });
      expect(merged.status).toBe(422);
      expect(Object.keys(merged.json?.error.fields ?? {})).toEqual(["assistanceWeightKg"]);
      const [row] = await db.select().from(workoutSets).where(eq(workoutSets.id, set.id));
      expect(row).toMatchObject({ addedWeightKg: 10, assistanceWeightKg: null, version: 1 });

      // The other way round the error names the key that was sent (the added weight).
      const assisted = await addSetTo(owner, session.id, entry.id, { reps: 6, assistanceWeightKg: 20 });
      const reverse = await api.patchSet(owner, session.id, entry.id, assisted.id, { version: 1, addedWeightKg: 5 });
      expect(reverse.status).toBe(422);
      expect(Object.keys(reverse.json?.error.fields ?? {})).toEqual(["addedWeightKg"]);
    });
  });

  it("removes a set and appends after the remaining ones", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    const second = await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 7 });
    expect((await api.removeSet(owner, session.id, entry.id, set.id)).status).toBe(204);
    const third = await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 6 });
    expect(asSession(await api.get(owner, session.id)).exercises[0]?.sets.map((s) => s.id)).toEqual([second.id, third.id]);
    expect((await api.removeSet(owner, session.id, entry.id, set.id)).status).toBe(404);
  });

  it("reorders sets with the session exercise's version", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    const second = await addSetTo(owner, session.id, entry.id, { kind: "warmup", weightKg: 40, reps: 10 });
    const response = await api.patchExercise(owner, session.id, entry.id, { version: 1, setOrder: [second.id, set.id] });
    expect(response.status).toBe(200);
    expect(asEntry(response).sets.map((s) => s.id)).toEqual([second.id, set.id]);
    expect(asEntry(response).version).toBe(2);
    const stale = await api.patchExercise(owner, session.id, entry.id, { version: 1, setOrder: [set.id, second.id] });
    expect(stale.status).toBe(409);
    expect(stale.json?.error.current).toMatchObject({ id: entry.id, version: 2 });
    // The session's version is not involved.
    expect((await sessionRow(session.id))?.version).toBe(1);
  });

  it("concurrent adds to one exercise wait on the session lock and get the next positions, not a 409", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, BENCH);
    const outcome = await race(
      (tx) =>
        addSet(tx, owner, session.id, entry.id, { kind: "working", weightKg: 60, reps: 8, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: null, distanceM: null }),
      (tx) =>
        addSet(tx, owner, session.id, entry.id, { kind: "working", weightKg: 60, reps: 7, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: null, distanceM: null }),
    );
    expect(outcome.error).toBeUndefined();
    const rows = await db
      .select({ reps: workoutSets.reps, position: workoutSets.position })
      .from(workoutSets)
      .where(eq(workoutSets.sessionExerciseId, entry.id))
      .orderBy(asc(workoutSets.position));
    expect(rows).toEqual([
      { reps: 8, position: 0 },
      { reps: 7, position: 1 },
    ]);
  });

  it("a completion waiting on a concurrent removal of the only result is refused", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    const outcome = await race(
      (tx) => removeSet(tx, owner, session.id, entry.id, set.id, 1),
      (tx) => updateSession(tx, owner, session.id, { version: 1, status: "completed" }),
    );
    expect(outcome.error).toMatchObject({ status: 422, code: "no_recorded_sets" });
    expect((await sessionRow(session.id))?.status).toBe("active");
  });

  it("a set order naming a set of another exercise is 422", async () => {
    const owner = await createOwner();
    const { session, entry } = await sessionWithSet(owner);
    const other = await addEntry(owner, session.id, SQUAT);
    const foreign = await addSetTo(owner, session.id, other.id, { weightKg: 100, reps: 5 });
    const response = await api.patchExercise(owner, session.id, entry.id, { version: 1, setOrder: [foreign.id] });
    expect(response.status).toBe(422);
    expect(Object.keys(response.json?.error.fields ?? {})).toEqual(["setOrder"]);
  });
});

describe("PATCH /api/v1/workout-sessions/[id]", () => {
  it("edits name and note; omitted keys keep their value and an empty note clears", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner, { name: "朝" });
    const noted = asSession(await api.patch(owner, session.id, { version: 1, note: "肩が重い" }));
    expect(noted).toMatchObject({ name: "朝", note: "肩が重い", version: 2 });
    const renamed = asSession(await api.patch(owner, session.id, { version: 2, name: "夜" }));
    expect(renamed).toMatchObject({ name: "夜", note: "肩が重い", version: 3 });
    expect(asSession(await api.patch(owner, session.id, { version: 3, note: "" }))).toMatchObject({ name: "夜", note: "" });
    const invalid = await api.patch(owner, session.id, { version: 4, note: null });
    expect(invalid.status).toBe(422);
  });

  it("a stale version is 409 with the latest session; another owner's session is 404", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    await api.patch(owner, session.id, { version: 1, name: "A" });
    const stale = await api.patch(owner, session.id, { version: 1, name: "B" });
    expect(stale.status).toBe(409);
    expect(stale.json?.error.current).toMatchObject({ id: session.id, name: "A", version: 2 });

    const stranger = await createOwner();
    const foreign = await api.patch(stranger, session.id, { version: 2, name: "C" });
    const unknown = await api.patch(stranger, crypto.randomUUID(), { version: 2, name: "C" });
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect((await sessionRow(session.id))?.name).toBe("A");
  });

  describe("completion (spec 6.6)", () => {
    it("completes with an end time; duration = end - start", async () => {
      const owner = await createOwner();
      const { session } = await sessionWithSet(owner);
      await db
        .update(workoutSessions)
        .set({ startedAt: sql`now() - interval '75 minutes'` })
        .where(eq(workoutSessions.id, session.id));
      const response = await api.patch(owner, session.id, { version: 1, status: "completed" });
      expect(response.status).toBe(200);
      const completed = asSession(response);
      expect(completed.status).toBe("completed");
      expect(completed.endedAt).not.toBeNull();
      expect(completed.durationSeconds).toBe(Math.floor((Date.parse(completed.endedAt!) - Date.parse(completed.startedAt)) / 1000));
      expect(completed.durationSeconds).toBeGreaterThanOrEqual(75 * 60);
      expect(completed.durationSeconds).toBeLessThan(80 * 60);
    });

    it("is 422 no_recorded_sets with no working set that has a result, and keeps the session active", async () => {
      const owner = await createOwner();
      const session = await startEmpty(owner);
      const bench = await addEntry(owner, session.id, BENCH);
      const pullUp = await addEntry(owner, session.id, PULL_UP);
      await addSetTo(owner, session.id, bench.id, { kind: "warmup", weightKg: 40, reps: 10 }); // warm-up only
      await addSetTo(owner, session.id, bench.id, { weightKg: 60 }); // no reps
      await addSetTo(owner, session.id, bench.id, { reps: 8 }); // weighted without weight
      await addSetTo(owner, session.id, pullUp.id, { addedWeightKg: 10 }); // bodyweight without reps

      const refused = await api.patch(owner, session.id, { version: 1, status: "completed", name: "保存されない" });
      expect(refused.status).toBe(422);
      expect(refused.json?.error.code).toBe("no_recorded_sets");
      expect(await sessionRow(session.id)).toMatchObject({ status: "active", endedAt: null, version: 1, name: "" });

      // A bodyweight working set with reps is a result.
      await addSetTo(owner, session.id, pullUp.id, { reps: 5 });
      expect((await api.patch(owner, session.id, { version: 1, status: "completed" })).status).toBe(200);
    });

    it("an empty session cannot be completed", async () => {
      const owner = await createOwner();
      const session = await startEmpty(owner);
      expect((await api.patch(owner, session.id, { version: 1, status: "completed" })).status).toBe(422);
    });

    it("only 'completed' is accepted as a status", async () => {
      const owner = await createOwner();
      const { session } = await sessionWithSet(owner);
      await api.patch(owner, session.id, { version: 1, status: "completed" });
      const reopened = await api.patch(owner, session.id, { version: 2, status: "active" });
      expect(reopened.status).toBe(422);
      expect(Object.keys(reopened.json?.error.fields ?? {})).toEqual(["status"]);
    });

    it("re-sending completion keeps the first end time", async () => {
      const owner = await createOwner();
      const { session } = await sessionWithSet(owner);
      const first = asSession(await api.patch(owner, session.id, { version: 1, status: "completed" }));
      await db
        .update(workoutSessions)
        .set({ endedAt: sql`now() - interval '1 minute'`, startedAt: sql`now() - interval '2 minutes'` })
        .where(eq(workoutSessions.id, session.id));
      const pinned = (await sessionRow(session.id))!.endedAt!.toISOString();
      const again = asSession(await api.patch(owner, session.id, { version: first.version, status: "completed" }));
      expect(again.endedAt).toBe(pinned);
    });
  });

  describe("correcting a past session", () => {
    it("corrects sets, exercises, times and name after completion", async () => {
      const owner = await createOwner();
      const { session, entry, set } = await sessionWithSet(owner);
      const completed = asSession(await api.patch(owner, session.id, { version: 1, status: "completed" }));

      expect(asSet(await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, weightKg: 65 }))).toMatchObject({ weightKg: 65 });
      const added = await addEntry(owner, session.id, SQUAT);
      await addSetTo(owner, session.id, added.id, { weightKg: 100, reps: 5 });

      const times = await api.patch(owner, session.id, {
        version: completed.version,
        startedAt: "2026-03-10T09:00:00+09:00",
        endedAt: "2026-03-10T10:30:00+09:00",
        name: "訂正",
      });
      expect(times.status).toBe(200);
      expect(asSession(times)).toMatchObject({
        status: "completed",
        name: "訂正",
        startedAt: "2026-03-10T00:00:00.000Z",
        endedAt: "2026-03-10T01:30:00.000Z",
        durationSeconds: 5400,
      });
      expect(asSession(times).exercises.map((e) => e.id)).toEqual([entry.id, added.id]);
    });

    it("refuses an end before the start, and an end on a session in progress (422 on endedAt)", async () => {
      const owner = await createOwner();
      const { session } = await sessionWithSet(owner);
      const active = await api.patch(owner, session.id, { version: 1, endedAt: "2026-03-10T10:00:00Z" });
      expect(active.status).toBe(422);
      expect(Object.keys(active.json?.error.fields ?? {})).toEqual(["endedAt"]);

      const completed = asSession(await api.patch(owner, session.id, { version: 1, status: "completed" }));
      const backwards = await api.patch(owner, session.id, {
        version: completed.version,
        startedAt: "2026-03-10T10:00:00Z",
        endedAt: "2026-03-10T09:59:59Z",
      });
      expect(backwards.status).toBe(422);
      expect(Object.keys(backwards.json?.error.fields ?? {})).toEqual(["endedAt"]);
      for (const startedAt of ["2026-03-10", "2026-03-10T10:00:00", "yesterday"]) {
        expect((await api.patch(owner, session.id, { version: completed.version, startedAt })).status).toBe(422);
      }
    });

    it("completing with an explicit end uses it", async () => {
      const owner = await createOwner();
      const { session } = await sessionWithSet(owner);
      await api.patch(owner, session.id, { version: 1, startedAt: "2026-03-10T09:00:00Z" });
      const response = await api.patch(owner, session.id, { version: 2, status: "completed", endedAt: "2026-03-10T09:45:00Z" });
      expect(asSession(response)).toMatchObject({ endedAt: "2026-03-10T09:45:00.000Z", durationSeconds: 2700 });
    });
  });
});

describe("DELETE /api/v1/workout-sessions/[id]", () => {
  it("physically deletes the session with its exercises and sets (active or completed)", async () => {
    const owner = await createOwner();
    const { session, entry } = await sessionWithSet(owner);
    expect((await api.remove(owner, session.id)).status).toBe(204);
    expect(await sessionRow(session.id)).toBeUndefined();
    expect(await db.select().from(workoutSessionExercises).where(eq(workoutSessionExercises.id, entry.id))).toHaveLength(0);
    expect(await db.select().from(workoutSets).where(eq(workoutSets.sessionExerciseId, entry.id))).toHaveLength(0);
    expect((await api.get(owner, session.id)).status).toBe(404);

    const past = await sessionWithSet(owner);
    await api.patch(owner, past.session.id, { version: 1, status: "completed" });
    expect((await api.remove(owner, past.session.id, { version: 2 })).status).toBe(204);
  });

  it("another owner's session is the unknown-id 404 and is kept", async () => {
    const owner = await createOwner();
    const stranger = await createOwner();
    const theirs = await startEmpty(stranger);
    const mine = await startEmpty(owner);
    const foreign = await api.remove(owner, theirs.id);
    const unknown = await api.remove(owner, crypto.randomUUID());
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(await sessionRow(theirs.id)).toBeDefined();
    expect(await sessionRow(mine.id)).toBeDefined();
  });
});

describe("versioned deletes (the row's version in the JSON body)", () => {
  it("a stale version is 409 version_conflict with the latest row, and nothing is deleted", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    await api.patchSet(owner, session.id, entry.id, set.id, { version: 1, reps: 9 });
    const staleSet = await api.removeSet(owner, session.id, entry.id, set.id, { version: 1 });
    expect(staleSet.status).toBe(409);
    expect(staleSet.json?.error.code).toBe("version_conflict");
    expect(staleSet.json?.error.current).toMatchObject({ id: set.id, reps: 9, version: 2 });

    await api.patchExercise(owner, session.id, entry.id, { version: 1, setOrder: [set.id] });
    const staleEntry = await api.removeExercise(owner, session.id, entry.id, { version: 1 });
    expect(staleEntry.status).toBe(409);
    expect(staleEntry.json?.error.current).toMatchObject({ id: entry.id, version: 2 });

    await api.patch(owner, session.id, { version: 1, name: "改名" });
    const staleSession = await api.remove(owner, session.id, { version: 1 });
    expect(staleSession.status).toBe(409);
    expect(staleSession.json?.error.current).toMatchObject({ id: session.id, name: "改名", version: 2 });

    const kept = asSession(await api.get(owner, session.id));
    expect(kept.exercises.map((e) => [e.id, e.sets.map((x) => x.id)])).toEqual([[entry.id, [set.id]]]);

    // With the current versions all three go through.
    expect((await api.removeSet(owner, session.id, entry.id, set.id, { version: 2 })).status).toBe(204);
    expect((await api.removeExercise(owner, session.id, entry.id, { version: 2 })).status).toBe(204);
    expect((await api.remove(owner, session.id, { version: 2 })).status).toBe(204);
  });

  it("requires the version in the body (missing, query-only or malformed is 422)", async () => {
    const owner = await createOwner();
    const { session, entry, set } = await sessionWithSet(owner);
    for (const body of [{}, { version: "1" }, { version: 0 }, { version: 1, force: true }]) {
      expect((await api.removeSet(owner, session.id, entry.id, set.id, body)).status, JSON.stringify(body)).toBe(422);
      expect((await api.removeExercise(owner, session.id, entry.id, body)).status).toBe(422);
      expect((await api.remove(owner, session.id, body)).status).toBe(422);
    }
    // No body at all, and the version only in the query, are both refused.
    for (const path of [`${PATH}/${session.id}`, `${PATH}/${session.id}?version=1`]) {
      const response = await call(routes.remove, path, { method: "DELETE", owner, key: crypto.randomUUID(), params: { id: session.id } });
      expect(response.status, path).toBe(422);
    }
    expect(await sessionRow(session.id)).toBeDefined();
  });
});

describe("another owner's existing exercise and set ids", () => {
  it("PATCH / DELETE through their session or through mine are the unknown-id 404, and their rows stay", async () => {
    const owner = await createOwner();
    const stranger = await createOwner();
    const theirs = await sessionWithSet(stranger);
    const mine = await startEmpty(owner);
    const unknownEntry = await api.patchExercise(owner, mine.id, crypto.randomUUID(), { version: 1, setOrder: [] });
    expect(unknownEntry.status).toBe(404);
    const notFoundBody = unknownEntry.text;

    for (const sessionId of [theirs.session.id, mine.id]) {
      const responses = [
        await api.patchSet(owner, sessionId, theirs.entry.id, theirs.set.id, { version: 1, reps: 1 }),
        await api.removeSet(owner, sessionId, theirs.entry.id, theirs.set.id, { version: 1 }),
        await api.patchExercise(owner, sessionId, theirs.entry.id, { version: 1, setOrder: [theirs.set.id] }),
        await api.removeExercise(owner, sessionId, theirs.entry.id, { version: 1 }),
        await api.addSet(owner, sessionId, theirs.entry.id, { reps: 1, weightKg: 1 }),
      ];
      for (const response of responses) {
        expect(response.status).toBe(404);
        expect(response.text).toBe(notFoundBody);
      }
    }
    const [setRow] = await db.select().from(workoutSets).where(eq(workoutSets.id, theirs.set.id));
    expect(setRow).toMatchObject({ reps: 8, version: 1, ownerId: stranger });
    const [entryRow] = await db.select().from(workoutSessionExercises).where(eq(workoutSessionExercises.id, theirs.entry.id));
    expect(entryRow).toMatchObject({ version: 1, ownerId: stranger });
    expect(await db.select().from(workoutSets).where(eq(workoutSets.sessionExerciseId, theirs.entry.id))).toHaveLength(1);
  });
});

describe("corrected times are never in the future", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses startedAt / endedAt later than now (+60 s of clock skew), accepts up to it", async () => {
    const owner = await createOwner();
    const { session } = await sessionWithSet(owner);
    const completed = asSession(await api.patch(owner, session.id, { version: 1, status: "completed" }));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));

    const ahead = await api.patch(owner, session.id, {
      version: completed.version,
      startedAt: "2030-01-01T00:01:00.001Z",
      endedAt: "2030-01-01T00:02:00Z",
    });
    expect(ahead.status).toBe(422);
    expect(Object.keys(ahead.json?.error.fields ?? {}).sort()).toEqual(["endedAt", "startedAt"]);

    // A time zone offset does not change the instant: 09:01:00.001 JST is 00:01:00.001Z.
    const jst = await api.patch(owner, session.id, { version: completed.version, endedAt: "2030-01-01T09:01:00.001+09:00" });
    expect(jst.status).toBe(422);
    expect(Object.keys(jst.json?.error.fields ?? {})).toEqual(["endedAt"]);

    const edge = await api.patch(owner, session.id, {
      version: completed.version,
      startedAt: "2030-01-01T00:00:00Z",
      endedAt: "2030-01-01T09:01:00+09:00",
    });
    expect(edge.status).toBe(200);
    expect(asSession(edge)).toMatchObject({ endedAt: "2030-01-01T00:01:00.000Z", durationSeconds: 60 });
  });
});

describe("withdrawal", () => {
  it("removes the owner's sessions with the owner", async () => {
    const owner = await createOwner();
    const { session } = await sessionWithSet(owner);
    await db.delete(users).where(eq(users.id, owner));
    expect(await sessionRow(session.id)).toBeUndefined();
    expect(
      await db
        .select()
        .from(workoutSets)
        .where(and(eq(workoutSets.ownerId, owner))),
    ).toHaveLength(0);
  });
});
