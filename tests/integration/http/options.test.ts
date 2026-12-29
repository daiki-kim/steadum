import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { closeAllDbClients } from "@/server/db/client";
import { idempotencyRecords, users } from "@/server/db/schema";
import { created, defineRoute, ok, queryInt } from "@/server/http";

import { closeTestDb, getTestDb, testDatabaseUrl, uniqueTestId } from "../../support/db";
import { dedicatedDatabase } from "../support/dedicated-database";
import { call, createOwner, createWidget, ensureWidgetTable, testAuth, widgetCount, widgets } from "./support";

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

const records = (owner: string) =>
  getTestDb().select().from(idempotencyRecords).where(eq(idempotencyRecords.ownerId, owner));

describe("response headers", () => {
  const download = defineRoute({
    auth: testAuth,
    idempotent: true,
    body: z.object({ name: z.string() }),
    handler: async ({ tx, user, body }) => {
      const [row] = await tx.insert(widgets).values({ ownerId: user.id, name: body.name, quantity: 1 }).returning();
      return {
        status: 201,
        body: { id: row!.id },
        headers: {
          Location: `/api/v1/widgets/${row!.id}`,
          "Content-Disposition": 'attachment; filename="widget.json"',
          "Set-Cookie": "session=leak",
          "X-Debug": "not replayed",
        },
      };
    },
  });

  it("sends handler headers and replays Location, Content-Disposition and Content-Type only", async () => {
    const owner = await createOwner();
    const key = randomUUID();
    const send = () => call(download, "/api/v1/download", { method: "POST", owner, key, body: { name: `h-${key}` } });

    const first = await send();
    expect(first.status).toBe(201);
    expect(first.headers.get("location")).toBe(`/api/v1/widgets/${first.json!.id as string}`);
    expect(first.headers.get("content-disposition")).toBe('attachment; filename="widget.json"');
    expect(first.headers.get("x-debug")).toBe("not replayed");
    expect(first.headers.get("cache-control")).toBe("no-store");

    const replay = await send();
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.json).toEqual(first.json);
    expect(replay.headers.get("location")).toBe(first.headers.get("location"));
    expect(replay.headers.get("content-disposition")).toBe('attachment; filename="widget.json"');
    expect(replay.headers.get("content-type")).toBe(first.headers.get("content-type"));
    expect(replay.headers.get("set-cookie")).toBeNull();
    expect(replay.headers.get("x-debug")).toBeNull();
    expect(replay.headers.get("cache-control")).toBe("no-store");
  });

  it("does not let a handler override Cache-Control", async () => {
    const owner = await createOwner();
    const cached = defineRoute({
      auth: testAuth,
      handler: async () => ({ status: 200, body: {}, headers: { "Cache-Control": "public, max-age=600" } }),
    });
    expect((await call(cached, "/api/v1/cached", { owner })).headers.get("cache-control")).toBe("no-store");
  });
});

describe("isolation", () => {
  it("runs the handler at the requested isolation level (read committed by default)", async () => {
    const owner = await createOwner();
    const level = (isolation?: "repeatable read" | "serializable") =>
      defineRoute({
        auth: testAuth,
        isolation,
        handler: async ({ tx }) => {
          const [row] = await tx.execute<{ transaction_isolation: string }>(sql`SHOW transaction_isolation`);
          return ok({ level: row!.transaction_isolation });
        },
      });
    expect((await call(level(), "/x", { owner })).json).toEqual({ level: "read committed" });
    expect((await call(level("repeatable read"), "/x", { owner })).json).toEqual({ level: "repeatable read" });
    expect((await call(level("serializable"), "/x", { owner })).json).toEqual({ level: "serializable" });
  });

  it("retries the transaction on a serialization failure, discarding the failed attempt's writes", async () => {
    const owner = await createOwner();
    let attempts = 0;
    const flaky = defineRoute({
      auth: testAuth,
      idempotent: true,
      isolation: "serializable",
      handler: async ({ tx, user }) => {
        attempts += 1;
        await tx.insert(widgets).values({ ownerId: user.id, name: `try-${attempts}`, quantity: 1 });
        if (attempts === 1) throw Object.assign(new Error("could not serialize access"), { code: "40001" });
        return created({ attempts });
      },
    });
    const res = await call(flaky, "/api/v1/flaky", { method: "POST", owner, key: randomUUID() });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ attempts: 2 });
    expect(await widgetCount(owner)).toBe(1);
  });

  it("gives up after three serialization failures with 500", async () => {
    const owner = await createOwner();
    let attempts = 0;
    const hopeless = defineRoute({
      auth: testAuth,
      handler: async () => {
        attempts += 1;
        throw Object.assign(new Error("deadlock detected"), { code: "40P01" });
      },
    });
    const res = await call(hopeless, "/api/v1/hopeless", { owner });
    expect(res.status).toBe(500);
    expect(res.json?.error.code).toBe("internal_error");
    expect(attempts).toBe(3);
  });

  it("replays concurrent retries under repeatable read without a 500", async () => {
    const owner = await createOwner();
    const snapshotCreate = defineRoute({
      auth: testAuth,
      idempotent: true,
      isolation: "repeatable read",
      body: z.object({ name: z.string() }),
      handler: async ({ tx, user, body }) => {
        const [row] = await tx.insert(widgets).values({ ownerId: user.id, name: body.name, quantity: 1 }).returning();
        return created({ id: row!.id });
      },
    });
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => call(snapshotCreate, "/api/v1/rr", { method: "POST", owner, key, body: { name: "rr" } })),
    );
    for (const res of results) expect(res.status).toBe(201);
    expect(new Set(results.map((res) => res.json!.id)).size).toBe(1);
    expect(await widgetCount(owner)).toBe(1);
  });
});

describe("Content-Type", () => {
  it("returns 415 for a body route called without application/json", async () => {
    const owner = await createOwner();
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const res = await call(createWidget, "/api/v1/widgets", {
        method: "POST",
        owner,
        key: randomUUID(),
        rawBody: JSON.stringify({ name: "csrf", quantity: 1 }),
        headers: { "content-type": type },
      });
      expect(res.status, type).toBe(415);
      expect(res.json?.error.code).toBe("unsupported_media_type");
    }
    const missing = await call(createWidget, "/api/v1/widgets", {
      method: "POST",
      owner,
      key: randomUUID(),
      rawBody: JSON.stringify({ name: "csrf", quantity: 1 }),
    });
    expect(missing.status).toBe(415);
    expect(await widgetCount(owner)).toBe(0);
  });

  it("accepts application/json with parameters", async () => {
    const owner = await createOwner();
    const res = await call(createWidget, "/api/v1/widgets", {
      method: "POST",
      owner,
      key: randomUUID(),
      rawBody: JSON.stringify({ name: "utf8", quantity: 1 }),
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    expect(res.status).toBe(201);
  });
});

describe("queryInt", () => {
  const page = defineRoute({
    auth: testAuth,
    query: z.object({ limit: queryInt({ min: 1, max: 100 }).optional() }),
    handler: async ({ query }) => ok(query),
  });

  it("parses a decimal integer string", async () => {
    const owner = await createOwner();
    expect((await call(page, "/x?limit=20", { owner })).json).toEqual({ limit: 20 });
    expect((await call(page, "/x", { owner })).json).toEqual({});
  });

  it("rejects fractions, exponents, signs, blanks and out-of-range values with 422", async () => {
    const owner = await createOwner();
    for (const value of ["1.5", "1e2", "+5", " 5", "", "0x10", "abc", "0", "101", "99999999999"]) {
      const res = await call(page, `/x?limit=${encodeURIComponent(value)}`, { owner });
      expect(res.status, JSON.stringify(value)).toBe(422);
      expect(Object.keys(res.json!.error.fields)).toEqual(["limit"]);
    }
  });
});

describe("non-2xx results", () => {
  it("rolls back the handler's writes and records nothing when it returns a non-2xx result", async () => {
    const owner = await createOwner();
    const refusing = defineRoute({
      auth: testAuth,
      idempotent: true,
      handler: async ({ tx, user }) => {
        await tx.insert(widgets).values({ ownerId: user.id, name: "refused", quantity: 1 });
        return { status: 409, body: { error: { code: "busy", message: "Busy." } } };
      },
    });
    const res = await call(refusing, "/api/v1/refusing", { method: "POST", owner, key: randomUUID() });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: { code: "busy", message: "Busy." } });
    expect(await widgetCount(owner)).toBe(0);
    expect(await records(owner)).toEqual([]);
  });
});

describe("idempotency sweep", () => {
  // The sweep deletes expired records of every owner after any idempotent
  // request, and every integration file sends such requests. In the run's
  // shared database another file's request could sweep these fixtures first,
  // so the test could not tell its own request's sweep from another's
  // (FIX-37). This block has a database of its own: only its own request sweeps.
  const testDb = dedicatedDatabase();

  const ownRecords = (owner: string) =>
    testDb.db().select().from(idempotencyRecords).where(eq(idempotencyRecords.ownerId, owner)).then((rows) => rows.map((row) => row.idempotencyKey).sort());

  async function newOwner(): Promise<string> {
    const [user] = await testDb.db().insert(users).values({ googleSub: uniqueTestId("sub") }).returning({ id: users.id });
    return user!.id;
  }

  // No widget table in this database: a route that writes nothing but its idempotency record.
  const touch = defineRoute({ auth: testAuth, idempotent: true, handler: async () => created({}) });

  it("deletes expired records of any owner after an idempotent request", async () => {
    const stale = await newOwner();
    const record = (idempotencyKey: string, expiresAt: ReturnType<typeof sql>) => ({
      ownerId: stale,
      routeKey: "POST /api/v1/old",
      idempotencyKey,
      requestHash: "h",
      responseStatus: 201,
      responseBody: {},
      expiresAt,
    });
    await testDb.db().insert(idempotencyRecords).values([
      ...[1, 2, 3].map((n) => record(`old-${n}`, sql`now() - interval '1 hour'`)),
      record("live", sql`now() + interval '1 hour'`),
    ]);
    expect(await ownRecords(stale), "the expired records exist before the request").toEqual(["live", "old-1", "old-2", "old-3"]);

    const owner = await newOwner();
    const key = randomUUID();
    expect((await call(touch, "/api/v1/touch", { method: "POST", owner, key })).status).toBe(201);
    expect(await ownRecords(stale)).toEqual(["live"]);
    // The request's own record is live and stays.
    expect(await ownRecords(owner)).toEqual([key]);
  });
});

describe("idempotency scope", () => {
  it("rejects the same key with a different query string (422)", async () => {
    const owner = await createOwner();
    const tagged = defineRoute({
      auth: testAuth,
      idempotent: true,
      query: z.object({ tag: z.string() }),
      handler: async ({ tx, user, query }) => {
        await tx.insert(widgets).values({ ownerId: user.id, name: query.tag, quantity: 1 });
        return created({ tag: query.tag });
      },
    });
    const key = randomUUID();
    expect((await call(tagged, "/api/v1/tagged?tag=a", { method: "POST", owner, key })).status).toBe(201);
    const res = await call(tagged, "/api/v1/tagged?tag=b", { method: "POST", owner, key });
    expect(res.status).toBe(422);
    expect(res.json?.error.code).toBe("idempotency_key_reused");
    expect(await widgetCount(owner)).toBe(1);
  });
});
