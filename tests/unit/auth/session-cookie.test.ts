import { afterEach, describe, expect, it, vi } from "vitest";

import { clearLoginCookie, clearSessionCookie, loginCookie, readLoginCookie, readSessionCookie, sessionCookie } from "@/server/auth/cookie";

afterEach(() => vi.unstubAllEnvs());

describe("session cookie", () => {
  const expires = new Date("2026-12-28T00:00:00Z");

  it("is a __Host- cookie in production: httpOnly, SameSite=Lax, Secure, Path=/ and no Domain (SEC-6)", () => {
    vi.stubEnv("NODE_ENV", "production");
    const value = sessionCookie("tok", expires);
    expect(value).toBe("__Host-steadum_session=tok; Path=/; Expires=Mon, 28 Dec 2026 00:00:00 GMT; HttpOnly; SameSite=Lax; Secure");
    expect(value).not.toMatch(/Domain=/i);
  });

  it("has no prefix and is not Secure outside production (plain http in development)", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(sessionCookie("tok", expires)).toBe("steadum_session=tok; Path=/; Expires=Mon, 28 Dec 2026 00:00:00 GMT; HttpOnly; SameSite=Lax");
  });

  it("is cleared with Max-Age=0 and the same attributes", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(clearSessionCookie()).toBe("__Host-steadum_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure");
  });

  it("is read by the name of the environment only", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(readSessionCookie("steadum_session=old; __Host-steadum_session=new")).toBe("new");
    expect(readSessionCookie("steadum_session=old")).toBeUndefined();
    vi.stubEnv("NODE_ENV", "development");
    expect(readSessionCookie("steadum_session=old; __Host-steadum_session=new")).toBe("old");
  });

  it("has a login-cookie counterpart with the same rules", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(loginCookie("v", 3600)).toBe("__Host-steadum_login=v; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax; Secure");
    expect(clearLoginCookie()).toBe("__Host-steadum_login=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure");
    expect(readLoginCookie("steadum_login=a; __Host-steadum_login=b")).toBe("b");
    vi.stubEnv("NODE_ENV", "development");
    expect(loginCookie("v", 3600)).toBe("steadum_login=v; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax");
  });

  it("is read from a Cookie header among others", () => {
    expect(readSessionCookie("a=1; steadum_session=abc_-9; b=2")).toBe("abc_-9");
    expect(readSessionCookie("a=1")).toBeUndefined();
    expect(readSessionCookie(null)).toBeUndefined();
    expect(readSessionCookie("steadum_session=")).toBeUndefined();
  });
});
