import { sql } from "drizzle-orm";
import { expect } from "vitest";

import { exercises, workoutTemplateExercises, workoutTemplates } from "@/server/db/schema";
import { workoutSessionRoutes, type SessionExercise, type WorkoutSession, type WorkoutSet } from "@/server/workouts";

import { getTestDb } from "../../support/db";
import { call, testAuth } from "../http/support";

export const db = getTestDb();
export const routes = workoutSessionRoutes(testAuth);
export const PATH = "/api/v1/workout-sessions";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const key = () => crypto.randomUUID();

export const api = {
  list: (owner: string, query: string) => call(routes.list, `${PATH}${query}`, { owner }),
  start: (owner: string, body: unknown = {}, idempotencyKey = key()) =>
    call(routes.start, PATH, { method: "POST", owner, key: idempotencyKey, body }),
  active: (owner: string) => call(routes.active, `${PATH}/active`, { owner }),
  get: (owner: string, id: string) => call(routes.get, `${PATH}/${id}`, { owner, params: { id } }),
  patch: (owner: string, id: string, body: unknown) =>
    call(routes.update, `${PATH}/${id}`, { method: "PATCH", owner, key: key(), body, params: { id } }),
  remove: (owner: string, id: string, body: unknown = { version: 1 }) =>
    call(routes.remove, `${PATH}/${id}`, { method: "DELETE", owner, key: key(), body, params: { id } }),
  addExercise: (owner: string, id: string, exerciseId: string) =>
    call(routes.addExercise, `${PATH}/${id}/exercises`, { method: "POST", owner, key: key(), body: { exerciseId }, params: { id } }),
  patchExercise: (owner: string, id: string, sessionExerciseId: string, body: unknown) =>
    call(routes.updateExercise, `${PATH}/${id}/exercises/${sessionExerciseId}`, {
      method: "PATCH",
      owner,
      key: key(),
      body,
      params: { id, sessionExerciseId },
    }),
  removeExercise: (owner: string, id: string, sessionExerciseId: string, body: unknown = { version: 1 }) =>
    call(routes.removeExercise, `${PATH}/${id}/exercises/${sessionExerciseId}`, {
      method: "DELETE",
      owner,
      key: key(),
      body,
      params: { id, sessionExerciseId },
    }),
  addSet: (owner: string, id: string, sessionExerciseId: string, body: unknown = {}) =>
    call(routes.addSet, `${PATH}/${id}/exercises/${sessionExerciseId}/sets`, {
      method: "POST",
      owner,
      key: key(),
      body,
      params: { id, sessionExerciseId },
    }),
  patchSet: (owner: string, id: string, sessionExerciseId: string, setId: string, body: unknown) =>
    call(routes.updateSet, `${PATH}/${id}/exercises/${sessionExerciseId}/sets/${setId}`, {
      method: "PATCH",
      owner,
      key: key(),
      body,
      params: { id, sessionExerciseId, setId },
    }),
  removeSet: (owner: string, id: string, sessionExerciseId: string, setId: string, body: unknown = { version: 1 }) =>
    call(routes.removeSet, `${PATH}/${id}/exercises/${sessionExerciseId}/sets/${setId}`, {
      method: "DELETE",
      owner,
      key: key(),
      body,
      params: { id, sessionExerciseId, setId },
    }),
};

export async function startEmpty(owner: string, body: Record<string, unknown> = {}): Promise<WorkoutSession> {
  const response = await api.start(owner, body);
  expect(response.status).toBe(201);
  return response.json as unknown as WorkoutSession;
}

export async function addEntry(owner: string, sessionId: string, exerciseId: string): Promise<SessionExercise> {
  const response = await api.addExercise(owner, sessionId, exerciseId);
  expect(response.status).toBe(201);
  return response.json as unknown as SessionExercise;
}

export async function addSetTo(owner: string, sessionId: string, entryId: string, body: Record<string, unknown> = {}): Promise<WorkoutSet> {
  const response = await api.addSet(owner, sessionId, entryId, body);
  expect(response.status).toBe(201);
  return response.json as unknown as WorkoutSet;
}

export async function createCustomExercise(owner: string, values: Partial<typeof exercises.$inferInsert> = {}) {
  const [row] = await db
    .insert(exercises)
    .values({ ownerId: owner, name: "自作種目", category: "chest", equipment: "cable", recordMode: "weighted", ...values })
    .returning();
  return row!;
}

export async function createTemplate(owner: string, name: string, exerciseIds: string[]) {
  const [template] = await db.insert(workoutTemplates).values({ ownerId: owner, name }).returning();
  if (exerciseIds.length > 0) {
    await db
      .insert(workoutTemplateExercises)
      .values(exerciseIds.map((exerciseId, position) => ({ ownerId: owner, templateId: template!.id, exerciseId, position })));
  }
  return template!;
}

export async function waitUntilBlocked(pid: number) {
  for (let i = 0; i < 200; i++) {
    const rows = await db.execute<{ wait_event_type: string | null }>(sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`);
    if (rows[0]?.wait_event_type === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`backend ${pid} never blocked on a lock`);
}

/**
 * Runs `first` in a transaction held open, then `second` in another
 * transaction that must block on a lock before `first` commits. Returns the
 * outcome of `second`.
 */
export async function race<T>(first: (tx: Tx) => Promise<unknown>, second: (tx: Tx) => Promise<T>) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let done!: () => void;
  const firstDone = new Promise<void>((resolve) => (done = resolve));
  const tx1 = db.transaction(async (tx) => {
    await first(tx);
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
      return second(tx);
    })
    .then(
      (value) => ({ value, error: undefined as unknown }),
      (error: unknown) => ({ value: undefined, error }),
    );
  await waitUntilBlocked(await pidKnown);
  release();
  await tx1;
  return tx2;
}
