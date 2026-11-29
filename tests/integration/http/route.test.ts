import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { closeAllDbClients } from "@/server/db/client";
import { defineRoute, ok } from "@/server/http";

import { closeTestDb, getTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, createWidget, ensureWidgetTable, getWidget, patchWidget, testAuth, widgets } from "./support";

const NOT_FOUND = { error: { code: "not_found", message: "Resource not found." } };
const INTERNAL = { error: { code: "internal_error", message: "Something went wrong. Please try again." } };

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

describe("auth", () => {
  it("returns 401 unauthenticated when the resolver finds no user", async () => {
    const res = await call(createWidget, "/api/v1/widgets", { method: "POST", key: "k", body: { name: "a", quantity: 1 } });
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: { code: "unauthenticated", message: "Authentication required." } });
  });

  it("passes the resolved user to the handler", async () => {
    const owner = await createOwner();
    const whoami = defineRoute({ auth: testAuth, handler: async ({ user }) => ok({ id: user.id }) });
    const res = await call(whoami, "/api/v1/whoami", { owner });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ id: owner });
  });

  it("runs public routes without a user", async () => {
    const hello = defineRoute({ auth: "public", handler: async ({ user }) => ok({ user }) });
    const res = await call(hello, "/api/v1/hello");
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ user: null });
  });

  it("refuses to define an idempotent public route", () => {
    expect(() => defineRoute({ auth: "public", idempotent: true, handler: async () => ok({}) })).toThrow(/idempotent/);
  });
});

describe("404 hides existence", () => {
  it("answers another user's id, an unknown id and a malformed id with the same body", async () => {
    const alice = await createOwner();
    const bob = await createOwner();
    const made = await call(createWidget, "/api/v1/widgets", {
      method: "POST",
      owner: alice,
      key: randomUUID(),
      body: { name: "mine", quantity: 1 },
    });
    expect(made.status).toBe(201);
    const aliceId = made.json!.id as string;

    const responses = await Promise.all([
      call(getWidget, `/api/v1/widgets/${aliceId}`, { owner: bob, params: { id: aliceId } }),
      call(getWidget, `/api/v1/widgets/${randomUUID()}`, { owner: bob, params: { id: randomUUID() } }),
      call(getWidget, "/api/v1/widgets/not-a-uuid", { owner: bob, params: { id: "not-a-uuid" } }),
      call(patchWidget, `/api/v1/widgets/${aliceId}`, {
        method: "PATCH",
        owner: bob,
        key: randomUUID(),
        params: { id: aliceId },
        body: { version: 1, name: "stolen" },
      }),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(new Set(responses.map((res) => res.text)).size).toBe(1);

    const own = await call(getWidget, `/api/v1/widgets/${aliceId}`, { owner: alice, params: { id: aliceId } });
    expect(own.status).toBe(200);
    expect(own.json).toMatchObject({ name: "mine" });
  });
});

describe("unexpected errors", () => {
  it("returns 500 internal_error without the thrown message", async () => {
    const owner = await createOwner();
    const boom = defineRoute({
      auth: testAuth,
      handler: async () => {
        throw new Error("password=hunter2 at 10.0.0.5");
      },
    });
    const res = await call(boom, "/api/v1/boom", { owner });
    expect(res.status).toBe(500);
    expect(res.json).toEqual(INTERNAL);
    expect(res.text).not.toContain("hunter2");
  });

  it("returns 500 for a database error that is not a constraint violation, without the SQL", async () => {
    const owner = await createOwner();
    const broken = defineRoute({
      auth: testAuth,
      handler: async ({ tx }) => {
        await tx.execute(sql`SELECT no_such_column FROM http_test.widgets`);
        return ok({});
      },
    });
    const res = await call(broken, "/api/v1/broken", { owner });
    expect(res.status).toBe(500);
    expect(res.json).toEqual(INTERNAL);
    expect(res.text).not.toMatch(/no_such_column|widgets|SELECT/);
  });

  it("rolls back the handler's writes when it fails", async () => {
    const owner = await createOwner();
    const name = `rollback-${randomUUID()}`;
    const halfway = defineRoute({
      auth: testAuth,
      handler: async ({ tx, user }) => {
        await tx.insert(widgets).values({ ownerId: user.id, name, quantity: 1 });
        throw new Error("after the insert");
      },
    });
    expect((await call(halfway, "/api/v1/halfway", { method: "POST", owner })).status).toBe(500);
    const left = await getTestDb().execute(sql`SELECT 1 FROM http_test.widgets WHERE name = ${name}`);
    expect(left.length).toBe(0);
  });

  it("marks API responses as not cacheable", async () => {
    const owner = await createOwner();
    const res = await call(getWidget, "/x", { owner, params: { id: randomUUID() } });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
  });
});

describe("request parsing", () => {
  it("returns 400 invalid_json for a body that is not JSON", async () => {
    const owner = await createOwner();
    const res = await call(createWidget, "/api/v1/widgets", { method: "POST", owner, key: "k1", body: "{nope" });
    expect(res.status).toBe(400);
    expect(res.json?.error.code).toBe("invalid_json");
  });

  it("validates the query string", async () => {
    const owner = await createOwner();
    const list = defineRoute({
      auth: testAuth,
      query: z.object({ from: z.iso.date() }),
      handler: async ({ query }) => ok(query),
    });
    expect((await call(list, "/api/v1/list?from=2026-11-01", { owner })).json).toEqual({ from: "2026-11-01" });
    const bad = await call(list, "/api/v1/list?from=yesterday", { owner });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.json!.error.fields)).toEqual(["from"]);
  });
});
