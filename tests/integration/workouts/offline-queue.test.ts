import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "@/client/api";
import { MutationQueue, memoryStorage, type QueueSender } from "@/client/mutation-queue";
import { closeAllDbClients } from "@/server/db/client";
import { workoutSessions, workoutSets } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { createOwner } from "../http/support";
import { addEntry, addSetTo, db, PATH, routes, startEmpty } from "./support";

/**
 * The client's real mutation queue (B-006) against the real session routes,
 * in process: the version chain (keyed by request path and body `version`)
 * must carry a PATCH's new version into a DELETE queued behind it while
 * offline, so both succeed once the connection is back (lessons.md).
 */

const BENCH = catalogId("exercise", "barbell-bench-press");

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

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const SET = new RegExp(`^${PATH}/([^/]+)/exercises/([^/]+)/sets/([^/]+)$`);
const SESSION = new RegExp(`^${PATH}/([^/]+)$`);

/** A `fetch` that dispatches to the route handlers as `owner`, or fails like a dropped connection while offline. */
function inProcessFetch(owner: string, network: { online: boolean }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!network.online) throw new TypeError("Failed to fetch");
    const path = String(input);
    const method = init?.method ?? "GET";
    let handler: Handler | undefined;
    let params: Record<string, string> = {};
    const set = SET.exec(path);
    const session = SESSION.exec(path);
    if (set) {
      params = { id: set[1]!, sessionExerciseId: set[2]!, setId: set[3]! };
      handler = method === "PATCH" ? routes.updateSet : method === "DELETE" ? routes.removeSet : undefined;
    } else if (session) {
      params = { id: session[1]! };
      handler = method === "PATCH" ? routes.update : method === "DELETE" ? routes.remove : undefined;
    }
    if (!handler) throw new Error(`no route for ${method} ${path}`);
    const headers = new Headers(init?.headers);
    headers.set("x-test-user", owner);
    return handler(new Request(`http://localhost${path}`, { method, headers, body: init?.body }), { params: Promise.resolve(params) });
  }) as typeof fetch;
}

function queueFor(owner: string, network: { online: boolean }) {
  const fetchImpl = inProcessFetch(owner, network);
  const send: QueueSender = (job) => apiFetch({ ...job.request, idempotencyKey: job.idempotencyKey }, fetchImpl);
  return new MutationQueue({ send, storage: memoryStorage() });
}

async function settled(queue: MutationQueue) {
  for (let i = 0; i < 200; i++) {
    const jobs = queue.jobs();
    if (jobs.every((job) => job.status !== "queued" && job.status !== "sending")) return jobs;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the queue never settled");
}

describe("offline PATCH then DELETE of the same row, sent through the client queue", () => {
  it("a set: the weight edit and the removal both succeed once back online", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const entry = await addEntry(owner, session.id, BENCH);
    const set = await addSetTo(owner, session.id, entry.id, { weightKg: 60, reps: 8 });
    const path = `${PATH}/${session.id}/exercises/${entry.id}/sets/${set.id}`;

    const network = { online: false };
    const queue = queueFor(owner, network);
    queue.enqueue(`set:${set.id}:weight`, { method: "PATCH", path, body: { version: set.version, weightKg: 62.5 } }, { draft: "62.5" });
    queue.enqueue(`set:${set.id}:remove`, { method: "DELETE", path, body: { version: set.version } });
    expect((await settled(queue)).map((job) => job.status)).toEqual(["failed", "failed"]);

    network.online = true;
    queue.retry();
    expect(await settled(queue)).toEqual([]);
    expect(await db.select().from(workoutSets).where(eq(workoutSets.id, set.id))).toHaveLength(0);
  });

  it("a session: the name edit and the deletion both succeed once back online", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const path = `${PATH}/${session.id}`;

    const network = { online: false };
    const queue = queueFor(owner, network);
    queue.enqueue(`session:${session.id}:name`, { method: "PATCH", path, body: { version: session.version, name: "胸" } }, { draft: "胸" });
    queue.enqueue(`session:${session.id}:delete`, { method: "DELETE", path, body: { version: session.version } });
    await settled(queue);

    network.online = true;
    queue.retry();
    expect(await settled(queue)).toEqual([]);
    expect(await db.select().from(workoutSessions).where(eq(workoutSessions.id, session.id))).toHaveLength(0);
  });

  it("control: the same DELETE with the version it was built with is a 409 once the PATCH has landed", async () => {
    const owner = await createOwner();
    const session = await startEmpty(owner);
    const path = `${PATH}/${session.id}`;
    const queue = queueFor(owner, { online: true });
    queue.enqueue(`session:${session.id}:name`, { method: "PATCH", path, body: { version: 1, name: "胸" } });
    await settled(queue);
    // A new queue has no chain record: it sends version 1 as built.
    const fresh = queueFor(owner, { online: true });
    fresh.enqueue(`session:${session.id}:delete`, { method: "DELETE", path, body: { version: 1 } });
    const [job] = await settled(fresh);
    expect(job).toMatchObject({ status: "conflict", error: { kind: "version_conflict" } });
    expect(await db.select().from(workoutSessions).where(eq(workoutSessions.id, session.id))).toHaveLength(1);
  });
});
