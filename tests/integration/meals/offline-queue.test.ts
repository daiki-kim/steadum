import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/client/api";
import { MutationQueue, memoryStorage, type QueueSender } from "@/client/mutation-queue";
import { closeAllDbClients } from "@/server/db/client";
import { foodEntries } from "@/server/db/schema";
import { catalogId } from "@/server/db/seed";
import { mealRoutes } from "@/server/meals";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, testAuth } from "../http/support";

/**
 * The client queue (B-006) against the real meal routes: its version chain
 * matches jobs by path and the body's `version`, so a DELETE has to carry the
 * version in its body like the PATCH does (lessons).
 */

const db = getTestDb();
const routes = mealRoutes(testAuth);
const RICE = catalogId("food", "rice-cooked");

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

const networkError = () => new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });

/** A sender that fails like the network while offline and otherwise calls the route handlers in-process. */
function routeSender(owner: string) {
  const state = { online: true };
  const send: QueueSender = async (job) => {
    if (!state.online) throw networkError();
    const { method, path, body } = job.request;
    const id = path.split("/").pop()!;
    const handler = method === "POST" ? routes.create : method === "PATCH" ? routes.update : routes.remove;
    const res = await call(handler, path, { method, owner, key: job.idempotencyKey, params: method === "POST" ? {} : { id }, body });
    if (res.status >= 300) {
      throw new ApiError({
        kind: res.status === 409 ? "version_conflict" : "validation",
        status: res.status,
        code: res.json?.error.code ?? "error",
        retryable: false,
        current: res.json?.error.current,
      });
    }
    return { status: res.status, data: res.json, replayed: res.headers.get("Idempotent-Replayed") === "true" };
  };
  return { send, state };
}

async function settle(queue: MutationQueue) {
  for (let i = 0; i < 100 && queue.jobs().some((job) => job.status === "queued" || job.status === "sending"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("offline correction then delete of one entry", () => {
  it("sends the PATCH and then the DELETE on the version it returned, and both succeed", async () => {
    const owner = await createOwner();
    const created = await call(routes.create, "/api/v1/food-entries", {
      method: "POST",
      owner,
      key: crypto.randomUUID(),
      body: { foodId: RICE, localDate: "2026-06-01", meal: "lunch", quantity: 100 },
    });
    const entry = created.json as unknown as { id: string; version: number };
    const path = `/api/v1/food-entries/${entry.id}`;

    const { send, state } = routeSender(owner);
    const queue = new MutationQueue({ send, storage: memoryStorage() });
    state.online = false;
    // Both built on the version the screen holds (1), while offline.
    queue.enqueue(`food-entry:${entry.id}:quantity`, { method: "PATCH", path, body: { version: entry.version, quantity: 150 } }, { draft: "150" });
    await settle(queue);
    queue.enqueue(`food-entry:${entry.id}:delete`, { method: "DELETE", path, body: { version: entry.version } }, {});
    await settle(queue);
    expect(queue.jobs().map((job) => job.status)).toEqual(["failed", "failed"]);

    state.online = true;
    queue.retry();
    await settle(queue);
    expect(queue.jobs()).toEqual([]);
    expect(await db.select().from(foodEntries).where(eq(foodEntries.id, entry.id))).toEqual([]);
  });
});
