import { randomUUID } from "node:crypto";
import { inspect } from "node:util";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { closeAllDbClients } from "@/server/db/client";
import { defineRoute, MAX_JSON_BODY_BYTES, ok } from "@/server/http";

import { closeTestDb, testDatabaseUrl } from "../../support/db";
import { call, createOwner, createWidget, ensureWidgetTable, testAuth, widgetCount, widgets } from "./support";

/** SEC-6: request bodies are capped at 64 KB, and an unexpected database error never logs its bound values. */

const TOO_LARGE = { error: { code: "payload_too_large", message: "The request body is too large." } };

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
  await ensureWidgetTable();
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

/** A JSON body of exactly `bytes` bytes: `{"name":"aaa…","quantity":1}`. */
function bodyOf(bytes: number): string {
  const frame = JSON.stringify({ name: "", quantity: 1 });
  return JSON.stringify({ name: "a".repeat(bytes - frame.length), quantity: 1 });
}

/** A streamed body (no Content-Length) that yields `chunks` chunks of 16 KB; counts how many were pulled. */
function streamedRequest(chunks: number) {
  let pulled = 0;
  const chunk = new TextEncoder().encode("a".repeat(16 * 1024));
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= chunks) return controller.close();
      pulled += 1;
      controller.enqueue(chunk);
    },
  });
  return { body, pulled: () => pulled };
}

describe("request body size", () => {
  it("accepts a body of exactly 64 KB", async () => {
    const owner = await createOwner();
    const body = bodyOf(MAX_JSON_BODY_BYTES);
    expect(Buffer.byteLength(body)).toBe(64 * 1024);
    const res = await call(createWidget, "/api/v1/widgets", { method: "POST", owner, key: randomUUID(), body });
    expect(res.status).toBe(201);
  });

  it("refuses a body one byte over 64 KB with 413, writing nothing", async () => {
    const owner = await createOwner();
    const res = await call(createWidget, "/api/v1/widgets", { method: "POST", owner, key: randomUUID(), body: bodyOf(MAX_JSON_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    expect(res.json).toEqual(TOO_LARGE);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await widgetCount(owner)).toBe(0);
  });

  it("refuses a declared Content-Length over 64 KB before reading the body", async () => {
    const owner = await createOwner();
    const stream = streamedRequest(1000);
    const request = new Request("http://localhost/api/v1/widgets", {
      method: "POST",
      headers: { "x-test-user": owner, "idempotency-key": randomUUID(), "content-type": "application/json", "content-length": String(16 * 1024 * 1000) },
      body: stream.body,
      duplex: "half",
    } as RequestInit);
    const res = await createWidget(request, { params: Promise.resolve({}) });
    expect(res.status).toBe(413);
    expect(stream.pulled()).toBeLessThanOrEqual(1);
  });

  it("stops reading a streamed body (no Content-Length) as soon as it passes 64 KB", async () => {
    const owner = await createOwner();
    const stream = streamedRequest(1000); // 16 MB if read to the end
    const request = new Request("http://localhost/api/v1/widgets", {
      method: "POST",
      headers: { "x-test-user": owner, "idempotency-key": randomUUID(), "content-type": "application/json" },
      body: stream.body,
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();
    const res = await createWidget(request, { params: Promise.resolve({}) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual(TOO_LARGE);
    // 64 KB is 4 chunks; the fifth passes the limit. A small read-ahead is allowed, the rest is never pulled.
    expect(stream.pulled()).toBeLessThanOrEqual(7);
  });

  it("does not read the body of a route that takes none", async () => {
    const owner = await createOwner();
    const bodyless = defineRoute({ auth: testAuth, handler: async () => ok({ fine: true }) });
    const res = await call(bodyless, "/api/v1/bodyless", { method: "POST", owner, rawBody: "x".repeat(MAX_JSON_BODY_BYTES * 2) });
    expect(res.status).toBe(200);
  });
});

describe("unexpected-error log", () => {
  it("logs the failed statement without its bound values", async () => {
    const owner = await createOwner();
    const secret = `leak-${randomUUID()}@example.com`;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = defineRoute({
      auth: testAuth,
      body: z.object({ value: z.string() }),
      handler: async ({ tx, user, body }) => {
        // `quantity` is an integer: the bound text value fails in Postgres (22P02), wrapped by Drizzle.
        await tx.insert(widgets).values({ ownerId: user.id, name: body.value, quantity: body.value as unknown as number });
        return ok({});
      },
    });
    const res = await call(broken, "/api/v1/broken", { method: "POST", owner, body: { value: secret } });
    expect(res.status).toBe(500);
    expect(errors).toHaveBeenCalledTimes(1);
    const printed = inspect(errors.mock.calls[0], { depth: 10 });
    expect(printed).toContain("[api] unhandled error");
    expect(printed).toContain('insert into "http_test"."widgets"');
    expect(printed).toContain("22P02");
    expect(printed).not.toContain(secret);
  });
});
