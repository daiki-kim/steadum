import { describe, expect, it, vi } from "vitest";

import { ApiError, apiFetch, newIdempotencyKey } from "./api";

type Reply = { status: number; body?: unknown; text?: string; headers?: Record<string, string> };

function fakeFetch(reply: Reply | (() => Promise<Response>)) {
  return vi.fn<typeof fetch>(async () => {
    if (typeof reply === "function") return reply();
    const text = reply.text ?? (reply.body === undefined ? null : JSON.stringify(reply.body));
    const headers = new Headers(reply.headers);
    if (reply.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(text, { status: reply.status, headers });
  });
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("expected the request to fail");
}

describe("apiFetch request", () => {
  it("sends the Idempotency-Key, a JSON body and same-origin credentials", async () => {
    const fetchImpl = fakeFetch({ status: 201, body: { id: "a" } });
    const result = await apiFetch(
      { method: "POST", path: "/api/v1/widgets", body: { name: "x" }, idempotencyKey: "key-1" },
      fetchImpl,
    );
    expect(result).toEqual({ status: 201, data: { id: "a" }, replayed: false });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("/api/v1/widgets");
    const headers = new Headers(init!.headers);
    expect(init!.method).toBe("POST");
    expect(headers.get("idempotency-key")).toBe("key-1");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("accept")).toBe("application/json");
    expect(init!.body).toBe(JSON.stringify({ name: "x" }));
    expect(init!.credentials).toBe("same-origin");
  });

  it("sends no body and no content type without one", async () => {
    const fetchImpl = fakeFetch({ status: 204 });
    const result = await apiFetch({ method: "DELETE", path: "/api/v1/widgets/1", idempotencyKey: "k" }, fetchImpl);
    expect(result).toEqual({ status: 204, data: undefined, replayed: false });
    const init = fetchImpl.mock.calls[0]![1]!;
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).has("content-type")).toBe(false);
  });

  it("reports a replayed response", async () => {
    const fetchImpl = fakeFetch({ status: 200, body: { ok: true }, headers: { "Idempotent-Replayed": "true" } });
    const result = await apiFetch({ method: "PATCH", path: "/x", body: {}, idempotencyKey: "k" }, fetchImpl);
    expect(result.replayed).toBe(true);
  });

  it("creates distinct keys that the server accepts (printable ASCII, no spaces)", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[\x21-\x7e]{1,255}$/);
  });
});

describe("apiFetch error classification", () => {
  it("is a retryable network error when fetch itself rejects", async () => {
    const error = await failure(apiFetch({ method: "GET", path: "/x" }, vi.fn(async () => Promise.reject(new TypeError("Failed to fetch")))));
    expect(error).toMatchObject({ kind: "network", status: 0, retryable: true });
  });

  it.each([
    [400, "invalid_json", "bad_request", false],
    [401, "unauthenticated", "unauthenticated", true],
    [403, "csrf_failed", "forbidden", false],
    [404, "not_found", "not_found", false],
    [415, "unsupported_media_type", "unsupported_media_type", false],
    [500, "internal_error", "server", true],
    [503, "not_ready", "server", true],
  ] as const)("%i %s is %s (retryable: %s)", async (status, code, kind, retryable) => {
    const error = await failure(apiFetch({ method: "GET", path: "/x" }, fakeFetch({ status, body: { error: { code, message: "m" } } })));
    expect(error).toMatchObject({ status, code, kind, retryable });
  });

  it("422 carries the per-field errors", async () => {
    const body = { error: { code: "validation_failed", message: "m", fields: { name: "Required", "sets.0.reps": "Too big" } } };
    const error = await failure(apiFetch({ method: "POST", path: "/x", body: {} }, fakeFetch({ status: 422, body })));
    expect(error).toMatchObject({ kind: "validation", retryable: false, fields: { name: "Required", "sets.0.reps": "Too big" } });
  });

  it("409 version_conflict carries the latest representation", async () => {
    const body = { error: { code: "version_conflict", message: "m", current: { id: "a", name: "new", version: 3 } } };
    const error = await failure(apiFetch({ method: "PATCH", path: "/x", body: {} }, fakeFetch({ status: 409, body })));
    expect(error).toMatchObject({ kind: "version_conflict", retryable: false, current: { id: "a", name: "new", version: 3 } });
  });

  it("any other 409 is a conflict, with fields when the server names one", async () => {
    const body = { error: { code: "duplicate_date", message: "m", fields: { localDate: "Taken" } } };
    const error = await failure(apiFetch({ method: "POST", path: "/x", body: {} }, fakeFetch({ status: 409, body })));
    expect(error).toMatchObject({ kind: "conflict", code: "duplicate_date", fields: { localDate: "Taken" } });
    expect(error.current).toBeUndefined();
  });

  it("classifies by status when the body is not the API error shape (a proxy's HTML page)", async () => {
    const error = await failure(apiFetch({ method: "GET", path: "/x" }, fakeFetch({ status: 502, text: "<html>Bad gateway</html>", headers: { "content-type": "text/html" } })));
    expect(error).toMatchObject({ kind: "server", status: 502, code: "unknown", retryable: true });
  });

  it("keeps the server message out of anything shown to the user", async () => {
    const error = await failure(apiFetch({ method: "GET", path: "/x" }, fakeFetch({ status: 500, body: { error: { code: "internal_error", message: "Something went wrong." } } })));
    expect(error.serverMessage).toBe("Something went wrong.");
    expect(error.toJSON()).toEqual({ kind: "server", status: 500, code: "internal_error", retryable: true });
  });

  it("serializes to a plain object that survives JSON (for sessionStorage)", async () => {
    const body = { error: { code: "version_conflict", message: "m", current: { version: 2 } } };
    const error = await failure(apiFetch({ method: "PATCH", path: "/x", body: {} }, fakeFetch({ status: 409, body })));
    expect(JSON.parse(JSON.stringify(error.toJSON()))).toEqual({ kind: "version_conflict", status: 409, code: "version_conflict", retryable: false, current: { version: 2 } });
  });
});
