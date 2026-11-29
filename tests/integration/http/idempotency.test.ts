import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { closeAllDbClients } from "@/server/db/client";
import { idempotencyRecords } from "@/server/db/schema";
import { created, defineRoute } from "@/server/http";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, createWidget, ensureWidgetTable, incrementWidget, testAuth, widgetCount, widgets } from "./support";

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
  await ensureWidgetTable();
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

const post = (owner: string, key: string | undefined, body: unknown) =>
  call(createWidget, "/api/v1/widgets", { method: "POST", owner, key, body });

const increment = (owner: string, id: string, key: string, by = 1) =>
  call(incrementWidget, `/api/v1/widgets/${id}/increment`, { method: "POST", owner, key, params: { id }, body: { by } });

async function records(owner: string) {
  return getTestDb().select().from(idempotencyRecords).where(eq(idempotencyRecords.ownerId, owner));
}

describe("Idempotency-Key", () => {
  it("replays the first response for a retry and creates one row", async () => {
    const owner = await createOwner();
    const key = randomUUID();
    const first = await post(owner, key, { name: "once", quantity: 2 });
    const second = await post(owner, key, { quantity: 2, name: "once" });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    // jsonb normalizes key order, so the replay is equal as JSON, not byte-for-byte.
    expect(second.json).toEqual(first.json);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    expect(await widgetCount(owner)).toBe(1);
  });

  it("creates one row when the same request arrives concurrently", async () => {
    const owner = await createOwner();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => post(owner, key, { name: "race", quantity: 1 })));
    for (const res of results) expect(res.status).toBe(201);
    expect(new Set(results.map((res) => res.json!.id)).size).toBe(1);
    expect(await widgetCount(owner)).toBe(1);
  });

  it("rejects the same key with a different body (422 idempotency_key_reused)", async () => {
    const owner = await createOwner();
    const key = randomUUID();
    await post(owner, key, { name: "first", quantity: 1 });
    const res = await post(owner, key, { name: "second", quantity: 1 });
    expect(res.status).toBe(422);
    expect(res.json?.error.code).toBe("idempotency_key_reused");
    expect(await widgetCount(owner)).toBe(1);
  });

  it("treats the same key on another route as a new request", async () => {
    const owner = await createOwner();
    const key = randomUUID();
    const made = await post(owner, key, { name: "w", quantity: 1 });
    const id = made.json!.id as string;
    const bumped = await increment(owner, id, key);
    expect(bumped.status).toBe(200);
    expect(bumped.json).toMatchObject({ id, quantity: 2 });
  });

  it("treats the same key on another resource of the same route as a new request", async () => {
    const owner = await createOwner();
    const a = (await post(owner, randomUUID(), { name: "a", quantity: 1 })).json!.id as string;
    const b = (await post(owner, randomUUID(), { name: "b", quantity: 1 })).json!.id as string;
    const key = randomUUID();
    const ra = await increment(owner, a, key);
    const rb = await increment(owner, b, key);
    expect(ra.json).toMatchObject({ id: a, quantity: 2 });
    expect(rb.json).toMatchObject({ id: b, quantity: 2 });
    expect(rb.headers.get("idempotent-replayed")).toBeNull();
  });

  it("treats the same key from another owner as a new request", async () => {
    const alice = await createOwner();
    const bob = await createOwner();
    const key = randomUUID();
    const ra = await post(alice, key, { name: "shared", quantity: 1 });
    const rb = await post(bob, key, { name: "shared", quantity: 1 });
    expect(rb.status).toBe(201);
    expect(rb.json!.id).not.toBe(ra.json!.id);
    expect(await widgetCount(alice)).toBe(1);
    expect(await widgetCount(bob)).toBe(1);
  });

  it("scopes the record by owner, method + path (with the resource id) and key", async () => {
    const owner = await createOwner();
    const id = (await post(owner, "create-key", { name: "scoped", quantity: 1 })).json!.id as string;
    await increment(owner, id, "inc-key");
    const routeKeys = (await records(owner)).map((row) => [row.routeKey, row.idempotencyKey]).sort();
    expect(routeKeys).toEqual([
      ["POST /api/v1/widgets", "create-key"],
      [`POST /api/v1/widgets/${id}/increment`, "inc-key"],
    ]);
  });

  it("does not record failed requests, so a corrected retry with the same key succeeds", async () => {
    const owner = await createOwner();
    const key = randomUUID();
    const rejected = await post(owner, key, { name: "zero", quantity: 0 });
    expect(rejected.status).toBe(422);
    expect(await records(owner)).toEqual([]);
    const fixed = await post(owner, key, { name: "zero", quantity: 1 });
    expect(fixed.status).toBe(201);
  });

  it("records the response in the same transaction as the effect", async () => {
    const owner = await createOwner();
    const name = `atomic-${randomUUID()}`;
    // The insert succeeds, then storing the response fails (BigInt is not JSON):
    // the insert must be rolled back with it.
    const unstorable = defineRoute({
      auth: testAuth,
      idempotent: true,
      handler: async ({ tx, user }) => {
        await tx.insert(widgets).values({ ownerId: user.id, name, quantity: 1 });
        return created({ n: 10n });
      },
    });
    const res = await call(unstorable, "/api/v1/unstorable", { method: "POST", owner, key: randomUUID() });
    expect(res.status).toBe(500);
    expect(await widgetCount(owner)).toBe(0);
    expect(await records(owner)).toEqual([]);
  });

  it("re-executes once the record has expired", async () => {
    const owner = await createOwner();
    const key = randomUUID();
    await post(owner, key, { name: "old", quantity: 1 });
    await getTestDb()
      .update(idempotencyRecords)
      .set({ expiresAt: sql`now() - interval '1 second'` })
      .where(and(eq(idempotencyRecords.ownerId, owner), eq(idempotencyRecords.idempotencyKey, key)));
    const again = await post(owner, key, { name: "new", quantity: 1 });
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotent-replayed")).toBeNull();
    expect(await widgetCount(owner)).toBe(2);
  });

  it("keeps records for 24 hours", async () => {
    const owner = await createOwner();
    await post(owner, randomUUID(), { name: "ttl", quantity: 1 });
    const [row] = await records(owner);
    const ttl = row!.expiresAt.getTime() - row!.createdAt.getTime();
    expect(Math.abs(ttl - 24 * 60 * 60 * 1000)).toBeLessThan(5_000);
  });

  it("requires the header on idempotent routes", async () => {
    const owner = await createOwner();
    const res = await post(owner, undefined, { name: "nokey", quantity: 1 });
    expect(res.status).toBe(400);
    expect(res.json?.error.code).toBe("idempotency_key_required");
    expect(await widgetCount(owner)).toBe(0);
  });

  it("rejects malformed keys", async () => {
    const owner = await createOwner();
    for (const key of ["x".repeat(256), "has space", "", "a,b"]) {
      const res = await call(createWidget, "/api/v1/widgets", {
        method: "POST",
        owner,
        headers: { "Idempotency-Key": key },
        body: { name: "bad", quantity: 1 },
      });
      expect(res.status, JSON.stringify(key)).toBe(400);
      expect(res.json?.error.code).toBe("invalid_idempotency_key");
    }
    expect(await widgetCount(owner)).toBe(0);
  });
});
