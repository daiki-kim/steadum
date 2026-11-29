import { afterEach, describe, expect, it, vi } from "vitest";

import { assertSameOrigin, isSameOriginRequest, needsOriginCheck } from "@/server/auth/csrf";
import { HttpError } from "@/server/http";

const req = (method: string, headers: Record<string, string>) =>
  new Request("http://internal:3000/api/v1/x", { method, headers });

afterEach(() => vi.unstubAllEnvs());

describe("CSRF origin check", () => {
  it("applies to every method except GET and HEAD", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) expect(needsOriginCheck(method)).toBe(true);
    for (const method of ["GET", "HEAD", "get"]) expect(needsOriginCheck(method)).toBe(false);
  });

  it("accepts an Origin whose host is the request's Host", () => {
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "https://steadum.com" }))).toBe(true);
    expect(isSameOriginRequest(req("POST", { host: "127.0.0.1:4100", origin: "http://127.0.0.1:4100" }))).toBe(true);
  });

  it("rejects a cross-site Origin, a missing Origin, `null` and a different port", () => {
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "https://evil.example" }))).toBe(false);
    expect(isSameOriginRequest(req("POST", { host: "steadum.com" }))).toBe(false);
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "null" }))).toBe(false);
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "https://steadum.com:8443" }))).toBe(false);
  });

  it("accepts only https origins in production, except on loopback hosts (local E2E of the production build)", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "https://steadum.com" }))).toBe(true);
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "http://steadum.com" }))).toBe(false);
    expect(isSameOriginRequest(req("POST", { host: "127.0.0.1:4100", origin: "http://127.0.0.1:4100" }))).toBe(true);
    expect(isSameOriginRequest(req("POST", { host: "localhost:3000", origin: "http://localhost:3000" }))).toBe(true);
  });

  it("accepts http and https outside production, and nothing else", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "http://steadum.com" }))).toBe(true);
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "ftp://steadum.com" }))).toBe(false);
  });

  it("rejects a sub-domain that merely ends with the host", () => {
    expect(isSameOriginRequest(req("POST", { host: "steadum.com", origin: "https://evil-steadum.com" }))).toBe(false);
  });

  it("throws 403 csrf_failed for a body-less POST from another site", () => {
    let caught: unknown;
    try {
      assertSameOrigin(req("POST", { host: "steadum.com", origin: "https://evil.example" }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpError);
    expect((caught as HttpError).status).toBe(403);
    expect((caught as HttpError).code).toBe("csrf_failed");
  });

  it("lets GET through without an Origin", () => {
    expect(() => assertSameOrigin(req("GET", { host: "steadum.com" }))).not.toThrow();
  });
});
