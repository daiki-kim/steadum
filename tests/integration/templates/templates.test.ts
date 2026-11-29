import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import {
  exercises,
  users,
  workoutSessionExercises,
  workoutSessions,
  workoutSets,
  workoutTemplateExercises,
  workoutTemplates,
} from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { templateRoutes, updateTemplate, type Template } from "@/server/templates";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

const db = getTestDb();
const routes = templateRoutes(testAuth);
const PATH = "/api/v1/workout-templates";

const BENCH = catalogId("exercise", "barbell-bench-press");
const PUSH_UP = catalogId("exercise", "push-up");
const SQUAT = catalogId("exercise", "barbell-back-squat");
const DEADLIFT = catalogId("exercise", "deadlift");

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

function list(owner: string, query = "") {
  return call(routes.list, `${PATH}${query}`, { owner });
}

function create(owner: string, body: unknown, key = crypto.randomUUID()) {
  return call(routes.create, PATH, { method: "POST", owner, key, body });
}

function get(owner: string, id: string) {
  return call(routes.get, `${PATH}/${id}`, { owner, params: { id } });
}

function patch(owner: string, id: string, body: unknown, key = crypto.randomUUID()) {
  return call(routes.update, `${PATH}/${id}`, { method: "PATCH", owner, key, body, params: { id } });
}

async function createTemplate(owner: string, body: Record<string, unknown> = {}): Promise<Template> {
  const response = await create(owner, { name: "Push", exerciseIds: [BENCH, PUSH_UP], ...body });
  expect(response.status).toBe(201);
  return response.json as unknown as Template;
}

async function createExercise(owner: string, name = "自作種目") {
  const [row] = await db
    .insert(exercises)
    .values({ ownerId: owner, name, category: "chest", equipment: "cable", recordMode: "weighted" })
    .returning();
  return row!;
}

function items(response: { json?: unknown }): Template[] {
  return (response.json as { items: Template[] }).items;
}

function ids(template: Pick<Template, "exercises">) {
  return template.exercises.map((e) => e.exerciseId);
}

async function templateRow(id: string) {
  const [row] = await db.select().from(workoutTemplates).where(eq(workoutTemplates.id, id));
  return row;
}

async function exerciseRows(templateId: string) {
  return db
    .select()
    .from(workoutTemplateExercises)
    .where(eq(workoutTemplateExercises.templateId, templateId))
    .orderBy(asc(workoutTemplateExercises.position));
}

describe("POST /api/v1/workout-templates", () => {
  it("creates a template with a name, a note and ordered exercises (trimmed name, version 1)", async () => {
    const owner = await createOwner();
    const response = await create(owner, { name: "  Push A  ", note: "胸の日", exerciseIds: [PUSH_UP, BENCH] });
    expect(response.status).toBe(201);
    const template = response.json as unknown as Template;
    expect(template).toMatchObject({ name: "Push A", note: "胸の日", archived: false, version: 1 });
    expect(ids(template)).toEqual([PUSH_UP, BENCH]);
    expect(template.exercises[0]).toEqual({
      exerciseId: PUSH_UP,
      name: "Push-Up",
      category: "chest",
      equipment: "bodyweight",
      recordMode: "bodyweight",
      sideMultiplier: 1,
      common: true,
      archived: false,
    });

    expect(await templateRow(template.id)).toMatchObject({ ownerId: owner, name: "Push A", note: "胸の日", archivedAt: null });
    const rows = await exerciseRows(template.id);
    expect(rows.map((r) => [r.exerciseId, r.position, r.ownerId])).toEqual([
      [PUSH_UP, 0, owner],
      [BENCH, 1, owner],
    ]);
  });

  it("defaults the note to empty and allows a template with no exercises yet", async () => {
    const owner = await createOwner();
    const response = await create(owner, { name: "空" });
    expect(response.status).toBe(201);
    expect(response.json).toMatchObject({ name: "空", note: "", exercises: [] });
  });

  it("stores no weights, reps or set counts: such keys are refused, not dropped", async () => {
    const owner = await createOwner();
    for (const extra of [{ weightKg: 60 }, { reps: 10 }, { sets: 3 }, { ownerId: owner }, { archived: true }, { version: 1 }]) {
      const response = await create(owner, { name: "Push", exerciseIds: [BENCH], ...extra });
      expect(response.status).toBe(422);
    }
    // Exercises are ids only, not objects carrying a prescription.
    const prescribed = await create(owner, { name: "Push", exerciseIds: [{ exerciseId: BENCH, sets: 3, reps: 10 }] });
    expect(prescribed.status).toBe(422);
    expect(await db.select().from(workoutTemplates).where(eq(workoutTemplates.ownerId, owner))).toHaveLength(0);
  });

  it("accepts the owner's own exercises, archived ones included", async () => {
    const owner = await createOwner();
    const mine = await createExercise(owner, "しまった種目");
    await db.update(exercises).set({ archivedAt: new Date() }).where(eq(exercises.id, mine.id));
    const response = await create(owner, { name: "自作", exerciseIds: [mine.id, BENCH] });
    expect(response.status).toBe(201);
    const template = response.json as unknown as Template;
    expect(template.exercises[0]).toMatchObject({ exerciseId: mine.id, name: "しまった種目", common: false, archived: true });
  });

  it("answers another owner's exercise exactly like an unknown exercise id (404) and creates nothing", async () => {
    const owner = await createOwner();
    const theirs = await createExercise(await createOwner(), "他人の種目");
    const foreign = await create(owner, { name: "Push", exerciseIds: [BENCH, theirs.id] });
    const unknown = await create(owner, { name: "Push", exerciseIds: [BENCH, crypto.randomUUID()] });
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(await db.select().from(workoutTemplates).where(eq(workoutTemplates.ownerId, owner))).toHaveLength(0);
  });

  it.each([
    ["blank name", { name: "   " }, "name"],
    ["missing name", { name: undefined }, "name"],
    ["name over 100 characters", { name: "あ".repeat(101) }, "name"],
    ["note over 1000 characters", { note: "あ".repeat(1001) }, "note"],
    ["null note", { note: null }, "note"],
    ["malformed exercise id", { exerciseIds: ["bench"] }, "exerciseIds"],
    ["the same exercise twice", { exerciseIds: [BENCH, PUSH_UP, BENCH] }, "exerciseIds"],
    ["more than 50 exercises", { exerciseIds: Array.from({ length: 51 }, () => crypto.randomUUID()) }, "exerciseIds"],
  ])("refuses %s with 422 on the field", async (_label, overrides, field) => {
    const owner = await createOwner();
    const response = await create(owner, { name: "Push", exerciseIds: [BENCH], ...overrides });
    expect(response.status).toBe(422);
    expect(response.json?.error.code).toBe("validation_failed");
    expect(Object.keys(response.json?.error.fields ?? {}).some((key) => key.startsWith(field))).toBe(true);
  });

  it("accepts a name of exactly 100 characters and 50 exercises", async () => {
    const owner = await createOwner();
    const many = await Promise.all(Array.from({ length: 48 }, (_, i) => createExercise(owner, `種目${i}`)));
    const response = await create(owner, { name: "あ".repeat(100), exerciseIds: [BENCH, PUSH_UP, ...many.map((e) => e.id)] });
    expect(response.status).toBe(201);
    expect((response.json as unknown as Template).exercises).toHaveLength(50);
  });

  it("replays a resent request instead of creating a second template", async () => {
    const owner = await createOwner();
    const key = crypto.randomUUID();
    const first = await create(owner, { name: "Push", exerciseIds: [BENCH] }, key);
    const again = await create(owner, { name: "Push", exerciseIds: [BENCH] }, key);
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.json).toEqual(first.json);
    expect(await db.select().from(workoutTemplates).where(eq(workoutTemplates.ownerId, owner))).toHaveLength(1);
  });

  it("is 401 without a session", async () => {
    expect((await call(routes.create, PATH, { method: "POST", key: crypto.randomUUID(), body: { name: "x" } })).status).toBe(401);
  });
});

describe("GET /api/v1/workout-templates", () => {
  it("lists only the owner's own templates, each with its exercises in order", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner, { name: "Legs", exerciseIds: [SQUAT, DEADLIFT] });
    const theirs = await createTemplate(await createOwner(), { name: "Legs" });

    const response = await list(owner);
    expect(response.status).toBe(200);
    expect(items(response).map((t) => t.id)).toEqual([mine.id]);
    expect(ids(items(response)[0]!)).toEqual([SQUAT, DEADLIFT]);
    expect(items(response).map((t) => t.id)).not.toContain(theirs.id);
  });

  it("orders by name, then by creation within the same name", async () => {
    const owner = await createOwner();
    const b = await createTemplate(owner, { name: "B" });
    const a1 = await createTemplate(owner, { name: "A" });
    const a2 = await createTemplate(owner, { name: "A" });
    // Creation order is fixed by the data, not by the clock's resolution.
    await db.update(workoutTemplates).set({ createdAt: new Date("2026-01-02T00:00:00Z") }).where(eq(workoutTemplates.id, a1.id));
    await db.update(workoutTemplates).set({ createdAt: new Date("2026-01-01T00:00:00Z") }).where(eq(workoutTemplates.id, a2.id));
    expect(items(await list(owner)).map((t) => t.id)).toEqual([a2.id, a1.id, b.id]);
  });

  it("leaves archived templates out unless includeArchived=true", async () => {
    const owner = await createOwner();
    const kept = await createTemplate(owner, { name: "残す" });
    const gone = await createTemplate(owner, { name: "しまう" });
    expect((await patch(owner, gone.id, { version: 1, archived: true })).status).toBe(200);

    expect(items(await list(owner)).map((t) => t.id)).toEqual([kept.id]);
    const all = items(await list(owner, "?includeArchived=true"));
    expect(all.map((t) => t.id).sort()).toEqual([kept.id, gone.id].sort());
    expect(all.find((t) => t.id === gone.id)).toMatchObject({ archived: true, name: "しまう" });
  });

  it("rejects an unknown includeArchived value with 422", async () => {
    expect((await list(await createOwner(), "?includeArchived=yes")).status).toBe(422);
  });

  it("is 401 without a session", async () => {
    expect((await call(routes.list, PATH)).status).toBe(401);
  });
});

describe("GET /api/v1/workout-templates/[id]", () => {
  it("returns the owner's template, archived ones included", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    await patch(owner, mine.id, { version: 1, archived: true });
    expect(await get(owner, mine.id)).toMatchObject({ status: 200, json: { id: mine.id, name: "Push", archived: true } });
  });

  it("answers another owner's template exactly like an unknown or malformed id", async () => {
    const owner = await createOwner();
    const theirs = await createTemplate(await createOwner());
    const foreign = await get(owner, theirs.id);
    const unknown = await get(owner, crypto.randomUUID());
    const malformed = await get(owner, "not-a-uuid");
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(foreign.text).toBe(malformed.text);
  });
});

describe("PATCH /api/v1/workout-templates/[id]", () => {
  it("changes only the sent keys and bumps the version (omitted exerciseIds keep the exercises)", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner, { note: "メモ" });
    const response = await patch(owner, mine.id, { version: 1, name: "Push B" });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ ...mine, name: "Push B", version: 2 });
    expect((await exerciseRows(mine.id)).map((r) => r.exerciseId)).toEqual([BENCH, PUSH_UP]);
  });

  it("clears the exercises with an explicit empty list, and the note with an empty string", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner, { note: "メモ" });
    const response = await patch(owner, mine.id, { version: 1, exerciseIds: [], note: "" });
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ name: "Push", note: "", exercises: [], version: 2 });
    expect(await exerciseRows(mine.id)).toHaveLength(0);
  });

  it("reorders, adds and removes exercises, keeping the rows of exercises that stay", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner, { exerciseIds: [BENCH, PUSH_UP, SQUAT] });
    const before = new Map((await exerciseRows(mine.id)).map((r) => [r.exerciseId, r.id]));

    const response = await patch(owner, mine.id, { version: 1, exerciseIds: [SQUAT, DEADLIFT, BENCH] });
    expect(response.status).toBe(200);
    expect(ids(response.json as unknown as Template)).toEqual([SQUAT, DEADLIFT, BENCH]);

    const rows = await exerciseRows(mine.id);
    expect(rows.map((r) => [r.exerciseId, r.position])).toEqual([
      [SQUAT, 0],
      [DEADLIFT, 1],
      [BENCH, 2],
    ]);
    expect(rows.find((r) => r.exerciseId === SQUAT)!.id).toBe(before.get(SQUAT));
    expect(rows.find((r) => r.exerciseId === BENCH)!.id).toBe(before.get(BENCH));
    expect(rows.map((r) => r.exerciseId)).not.toContain(PUSH_UP);
  });

  it("swaps two exercises (each takes the other's position under the unique constraint)", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner, { exerciseIds: [BENCH, PUSH_UP] });
    const response = await patch(owner, mine.id, { version: 1, exerciseIds: [PUSH_UP, BENCH] });
    expect(response.status).toBe(200);
    expect((await exerciseRows(mine.id)).map((r) => [r.exerciseId, r.position])).toEqual([
      [PUSH_UP, 0],
      [BENCH, 1],
    ]);
  });

  it("leaves another owner's template exercises alone even when exercise and position match", async () => {
    const owner = await createOwner();
    const other = await createOwner();
    const theirs = await createTemplate(other, { exerciseIds: [BENCH, PUSH_UP, SQUAT] });
    const mine = await createTemplate(owner, { exerciseIds: [BENCH, PUSH_UP, SQUAT] });
    const theirRows = await exerciseRows(theirs.id);

    expect((await patch(owner, mine.id, { version: 1, exerciseIds: [SQUAT, BENCH] })).status).toBe(200);
    expect(await exerciseRows(theirs.id)).toEqual(theirRows);
    expect(await templateRow(theirs.id)).toMatchObject({ version: 1 });
  });

  it("refuses another owner's exercise with the unknown-id 404 and leaves the template unchanged", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    const theirs = await createExercise(await createOwner(), "他人の種目");
    const foreign = await patch(owner, mine.id, { version: 1, name: "改名", exerciseIds: [theirs.id] });
    const unknown = await patch(owner, mine.id, { version: 1, name: "改名", exerciseIds: [crypto.randomUUID()] });
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(unknown.text);
    expect(await templateRow(mine.id)).toMatchObject({ name: "Push", version: 1 });
    expect((await exerciseRows(mine.id)).map((r) => r.exerciseId)).toEqual([BENCH, PUSH_UP]);
  });

  it("is 409 version_conflict carrying the latest template when the version is stale, and writes nothing", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    await patch(owner, mine.id, { version: 1, name: "先に保存" });
    const stale = await patch(owner, mine.id, { version: 1, name: "後から保存", exerciseIds: [SQUAT] });
    expect(stale.status).toBe(409);
    expect(stale.json?.error).toMatchObject({ code: "version_conflict", current: { name: "先に保存", version: 2 } });
    expect((stale.json?.error.current as Template).exercises.map((e) => e.exerciseId)).toEqual([BENCH, PUSH_UP]);
    expect((await exerciseRows(mine.id)).map((r) => r.exerciseId)).toEqual([BENCH, PUSH_UP]);
  });

  it("requires the version", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    expect((await patch(owner, mine.id, { name: "x" })).status).toBe(422);
    expect((await patch(owner, mine.id, { version: 1.5, name: "x" })).status).toBe(422);
  });

  it.each([
    ["blank name", { name: " " }],
    ["null name", { name: null }],
    ["null exerciseIds", { exerciseIds: null }],
    ["duplicate exercise", { exerciseIds: [BENCH, BENCH] }],
    ["a set count", { sets: 3 }],
  ])("refuses %s with 422", async (_label, body) => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    expect((await patch(owner, mine.id, { version: 1, ...body })).status).toBe(422);
    expect(await templateRow(mine.id)).toMatchObject({ name: "Push", version: 1 });
  });

  it("treats another owner's template as unknown and leaves it unchanged (id and version both match)", async () => {
    const owner = await createOwner();
    const theirs = await createTemplate(await createOwner());
    const unknown = await patch(owner, crypto.randomUUID(), { version: 1, name: "x" });
    const response = await patch(owner, theirs.id, { version: 1, name: "乗っ取り", archived: true, exerciseIds: [] });
    expect(response.status).toBe(404);
    expect(response.text).toBe(unknown.text);
    expect(await templateRow(theirs.id)).toMatchObject({ name: "Push", archivedAt: null, version: 1 });
    expect(await exerciseRows(theirs.id)).toHaveLength(2);
  });

  it("archives (keeping the row, its exercises and the first archive time) and restores", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    const archived = await patch(owner, mine.id, { version: 1, archived: true });
    expect(archived.json).toMatchObject({ archived: true, version: 2 });
    const firstAt = (await templateRow(mine.id))!.archivedAt;
    expect(firstAt).toBeInstanceOf(Date);
    expect(await exerciseRows(mine.id)).toHaveLength(2);

    await patch(owner, mine.id, { version: 2, archived: true });
    expect((await templateRow(mine.id))!.archivedAt).toEqual(firstAt);

    const restored = await patch(owner, mine.id, { version: 3, archived: false });
    expect(restored.json).toMatchObject({ archived: false, version: 4 });
    expect(items(await list(owner)).map((t) => t.id)).toEqual([mine.id]);
  });

  it("allows editing an archived template", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    await patch(owner, mine.id, { version: 1, archived: true });
    const response = await patch(owner, mine.id, { version: 2, exerciseIds: [SQUAT] });
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ archived: true, version: 3 });
  });
});

describe("template changes never reach sessions", () => {
  /** A completed session started from `templateId`, with its own exercises and sets, as B-012 will write it. */
  async function recordSessionFrom(owner: string, templateId: string) {
    const [session] = await db
      .insert(workoutSessions)
      .values({
        ownerId: owner,
        templateId,
        name: "Push",
        note: "テンプレートから",
        status: "completed",
        startedAt: new Date("2026-06-01T10:00:00Z"),
        endedAt: new Date("2026-06-01T11:00:00Z"),
      })
      .returning();
    const sessionExercises = await db
      .insert(workoutSessionExercises)
      .values([
        { ownerId: owner, sessionId: session!.id, exerciseId: BENCH, position: 0, nameSnapshot: "Barbell Bench Press", recordModeSnapshot: "weighted", sideMultiplierSnapshot: 1 },
        { ownerId: owner, sessionId: session!.id, exerciseId: PUSH_UP, position: 1, nameSnapshot: "Push-Up", recordModeSnapshot: "bodyweight", sideMultiplierSnapshot: 1 },
      ])
      .returning();
    await db.insert(workoutSets).values([
      { ownerId: owner, sessionExerciseId: sessionExercises[0]!.id, position: 0, weightKg: 60, reps: 10 },
      { ownerId: owner, sessionExerciseId: sessionExercises[1]!.id, position: 0, reps: 20 },
    ]);
    return session!.id;
  }

  async function snapshot(sessionId: string) {
    const session = await db.select().from(workoutSessions).where(eq(workoutSessions.id, sessionId));
    const sessionExercises = await db
      .select()
      .from(workoutSessionExercises)
      .where(eq(workoutSessionExercises.sessionId, sessionId))
      .orderBy(asc(workoutSessionExercises.position));
    const sets = await db
      .select()
      .from(workoutSets)
      .where(inArray(workoutSets.sessionExerciseId, sessionExercises.map((e) => e.id)))
      .orderBy(asc(workoutSets.id));
    return { session, sessionExercises, sets };
  }

  it("renaming, re-noting, reordering, removing and adding exercises, then archiving, leaves the session and its sets as they were", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner, { note: "元のメモ" });
    const sessionId = await recordSessionFrom(owner, mine.id);
    const before = await snapshot(sessionId);

    expect((await patch(owner, mine.id, { version: 1, name: "Push 改", note: "新しいメモ" })).status).toBe(200);
    expect((await patch(owner, mine.id, { version: 2, exerciseIds: [PUSH_UP, BENCH] })).status).toBe(200);
    expect((await patch(owner, mine.id, { version: 3, exerciseIds: [SQUAT] })).status).toBe(200);
    expect((await patch(owner, mine.id, { version: 4, exerciseIds: [] })).status).toBe(200);
    expect((await patch(owner, mine.id, { version: 5, archived: true })).status).toBe(200);

    expect(await snapshot(sessionId)).toEqual(before);
    expect(before.session[0]).toMatchObject({ templateId: mine.id, name: "Push", note: "テンプレートから", version: 1 });
    expect(before.sessionExercises.map((e) => e.exerciseId)).toEqual([BENCH, PUSH_UP]);
    expect(before.sets).toHaveLength(2);
  });

  it("an archived template stays the session's template (archiving is not deleting)", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    const sessionId = await recordSessionFrom(owner, mine.id);
    await patch(owner, mine.id, { version: 1, archived: true });
    const [session] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, sessionId));
    expect(session!.templateId).toBe(mine.id);
    expect(await get(owner, mine.id)).toMatchObject({ status: 200, json: { archived: true } });
  });
});

describe("updateTemplate under concurrency", () => {
  async function waitUntilBlocked(pid: number) {
    for (let i = 0; i < 200; i++) {
      const rows = await db.execute<{ wait_event_type: string | null }>(
        sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`,
      );
      if (rows[0]?.wait_event_type === "Lock") return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`backend ${pid} never blocked on a lock`);
  }

  it("a second edit based on the same version waits for the first, then is a version conflict and writes nothing", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner, { exerciseIds: [BENCH, PUSH_UP] });

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let done!: () => void;
    const firstDone = new Promise<void>((resolve) => (done = resolve));
    const tx1 = db.transaction(async (tx) => {
      await updateTemplate(tx, owner, mine.id, { version: 1, exerciseIds: [PUSH_UP, BENCH, SQUAT] });
      done();
      await held;
    });
    await firstDone;

    let pid!: (n: number) => void;
    const pidKnown = new Promise<number>((resolve) => (pid = resolve));
    const tx2 = db
      .transaction(async (tx) => {
        const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
        pid(row!.pid);
        return updateTemplate(tx, owner, mine.id, { version: 1, exerciseIds: [DEADLIFT, BENCH] });
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await waitUntilBlocked(await pidKnown);
    release();
    await tx1;
    expect(await tx2).toMatchObject({ status: 409, code: "version_conflict" });
    expect((await exerciseRows(mine.id)).map((r) => r.exerciseId)).toEqual([PUSH_UP, BENCH, SQUAT]);
    expect(await templateRow(mine.id)).toMatchObject({ version: 2 });
  });
});

describe("withdrawal and catalog removal", () => {
  it("removes the owner's templates and their exercises with the owner", async () => {
    const owner = await createOwner();
    const mine = await createTemplate(owner);
    const kept = await createTemplate(await createOwner());
    await db.delete(users).where(eq(users.id, owner));
    expect(await templateRow(mine.id)).toBeUndefined();
    expect(await exerciseRows(mine.id)).toHaveLength(0);
    expect(await exerciseRows(kept.id)).toHaveLength(2);
  });

  it("drops a removed own exercise from the template (definition reference cascades)", async () => {
    const owner = await createOwner();
    const ex = await createExercise(owner);
    const mine = await createTemplate(owner, { exerciseIds: [ex.id, BENCH] });
    await db.delete(exercises).where(and(eq(exercises.id, ex.id), eq(exercises.ownerId, owner)));
    expect(ids((await get(owner, mine.id)).json as unknown as Template)).toEqual([BENCH]);
  });
});
