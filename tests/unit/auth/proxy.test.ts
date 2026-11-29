import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { config, proxy } from "@/proxy";

const request = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`http://steadum.test${path}`, { method: init.method ?? "GET", headers: { host: "steadum.test", ...init.headers } });

describe("src/proxy.ts", () => {
  it("refuses every non-GET/HEAD /api request without a same-origin Origin, public routes included", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const headers of [{ origin: "https://evil.example" }, {}] as Array<Record<string, string>>) {
        const res = proxy(request("/api/v1/some-public-route", { method, headers }));
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "csrf_failed", message: "The request origin is not allowed." } });
      }
    }
  });

  it("lets same-origin writes and any GET through", () => {
    expect(proxy(request("/api/v1/auth/login", { method: "POST", headers: { origin: "http://steadum.test" } })).headers.get("x-middleware-next")).toBe("1");
    expect(proxy(request("/api/v1/health/live")).headers.get("x-middleware-next")).toBe("1");
  });

  it("sends app pages without a session cookie to /login, and lets them through with one", () => {
    const res = proxy(request("/today"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://steadum.test/login");
    expect(proxy(request("/meals/2026-11-28", { headers: { cookie: "steadum_session=abc" } })).headers.get("x-middleware-next")).toBe("1");
  });

  it("runs on every page and the API, but not on static assets", () => {
    const [source] = config.matcher;
    const re = new RegExp(`^${source}$`);
    for (const path of ["/", "/login", "/today", "/meals/2026-11-28", "/settings", "/ui-fixtures", "/api/v1/auth/login", "/no-such-page"]) {
      expect(re.test(path), path).toBe(true);
    }
    for (const path of ["/_next/static/chunks/main.js", "/_next/image", "/favicon.ico", "/icon.svg", "/icon.png", "/apple-icon.png"]) {
      expect(re.test(path), path).toBe(false);
    }
    // SEC-6: only those exact icon files; other paths that start like them are pages (a 404) and get the policy.
    for (const path of ["/icon.svgx", "/icon.php", "/icon.", "/icons/a.png", "/apple-icon.png/x", "/favicon.ico.bak"]) {
      expect(re.test(path), path).toBe(true);
    }
  });

  it("covers the API and all five areas, but not /login", () => {
    for (const area of ["/today", "/workouts", "/meals", "/progress", "/settings"]) {
      for (const path of [area, `${area}/2026-11-28`]) {
        const res = proxy(request(path));
        expect(res.status, path).toBe(307);
        expect(res.headers.get("location"), path).toBe("http://steadum.test/login");
      }
    }
    expect(proxy(request("/api/v1/auth/login", { method: "POST" })).status).toBe(403);
    expect(proxy(request("/login")).status).toBe(200);
    // A path that only starts like an area is not one.
    expect(proxy(request("/todayish")).headers.get("x-middleware-next")).toBe("1");
  });

  it("reads the __Host- session cookie in production and the plain one elsewhere (SEC-6)", () => {
    const prev = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string>).NODE_ENV = "production";
      expect(proxy(request("/today", { headers: { cookie: "steadum_session=abc" } })).status).toBe(307);
      expect(proxy(request("/today", { headers: { cookie: "__Host-steadum_session=abc" } })).headers.get("x-middleware-next")).toBe("1");
      (process.env as Record<string, string>).NODE_ENV = "development";
      expect(proxy(request("/today", { headers: { cookie: "__Host-steadum_session=abc" } })).status).toBe(307);
      expect(proxy(request("/today", { headers: { cookie: "steadum_session=abc" } })).headers.get("x-middleware-next")).toBe("1");
    } finally {
      (process.env as Record<string, string>).NODE_ENV = prev!;
    }
  });

  it("gives /login a login cookie when the browser has none, and keeps an existing one (SEC-6)", () => {
    const set = proxy(request("/login")).headers.getSetCookie();
    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(/^steadum_login=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=3600; HttpOnly; SameSite=Lax$/);
    expect(proxy(request("/login")).headers.getSetCookie()[0]).not.toBe(set[0]);
    expect(proxy(request("/login", { headers: { cookie: "steadum_login=kept" } })).headers.getSetCookie()).toEqual([]);
    for (const path of ["/", "/settings", "/api/v1/auth/login-nonce"]) {
      expect(proxy(request(path, { method: "GET", headers: { cookie: "steadum_session=abc" } })).headers.getSetCookie(), path).toEqual([]);
    }
  });

  it("lets /login and the other pages outside the five areas through without a session cookie", () => {
    for (const path of ["/login", "/", "/ui-fixtures", "/no-such-page"]) {
      expect(proxy(request(path)).headers.get("x-middleware-next"), path).toBe("1");
    }
  });
});

const pageCsp = (path: string) => {
  const res = proxy(request(path, { headers: { cookie: "steadum_session=abc; __Host-steadum_session=abc" } }));
  const policy = res.headers.get("content-security-policy");
  expect(policy, path).toBeTruthy();
  return { res, policy: policy!, directives: new Map(policy!.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name!, values])) };
};

describe("Content-Security-Policy (SEC-4)", () => {
  it("is set, enforced, on every page response", () => {
    for (const path of ["/login", "/today", "/meals/2026-11-28", "/settings", "/ui-fixtures", "/"]) {
      const { res } = pageCsp(path);
      expect(res.headers.get("content-security-policy-report-only")).toBeNull();
    }
    // The redirect to /login has no body to protect, but /login itself does.
    expect(proxy(request("/login")).headers.get("content-security-policy")).toBeTruthy();
  });

  it("is not set on API responses (JSON, nothing to render)", () => {
    expect(proxy(request("/api/v1/health/live")).headers.get("content-security-policy")).toBeNull();
  });

  it("allows scripts only by a fresh per-request nonce (and what they load), plus Google's client script", () => {
    const a = pageCsp("/today");
    const b = pageCsp("/today");
    const script = a.directives.get("script-src")!;
    const nonce = script.find((v) => v.startsWith("'nonce-"))!;
    expect(nonce).toMatch(/^'nonce-[A-Za-z0-9+/]{22,}={0,2}'$/);
    expect(b.directives.get("script-src")).not.toContain(nonce);
    expect(script).toEqual(["'self'", nonce, "'strict-dynamic'", "https://accounts.google.com/gsi/client"]);
    expect(a.policy).not.toContain("'unsafe-eval'");
  });

  it("hands the policy (and so its nonce) to the renderer in the request's CSP header only", () => {
    const { res } = pageCsp("/login");
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(res.headers.get("content-security-policy"));
    // SEC-6: nothing read the separate `x-nonce` request header, so it is gone.
    expect(res.headers.get("x-middleware-request-x-nonce")).toBeNull();
    expect(res.headers.get("x-middleware-override-headers")?.split(",")).not.toContain("x-nonce");
  });

  it("allows no other external origin than Google Identity Services, and locks down objects, base, framing and forms", () => {
    const { policy, directives } = pageCsp("/settings");
    const nonce = directives.get("script-src")!.find((v) => v.startsWith("'nonce-"));
    expect(Object.fromEntries([...directives].filter(([name]) => name !== "script-src"))).toEqual({
      "default-src": ["'self'"],
      "style-src": ["'self'", nonce, "https://accounts.google.com/gsi/style"],
      "style-src-attr": ["'unsafe-inline'"],
      "img-src": ["'self'", "data:", "blob:"],
      "font-src": ["'self'"],
      "connect-src": ["'self'", "https://accounts.google.com/gsi/"],
      "frame-src": ["https://accounts.google.com/gsi/"],
      "object-src": ["'none'"],
      "base-uri": ["'none'"],
      "frame-ancestors": ["'none'"],
      "form-action": ["'self'"],
    });
    for (const origin of policy.match(/https?:\/\/[^\s;]+/g) ?? []) expect(origin).toMatch(/^https:\/\/accounts\.google\.com\/gsi\//);
  });

  it("relaxes development only: 'unsafe-eval' for React's dev error stacks, any <style> for the dev runtime", () => {
    const prev = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string>).NODE_ENV = "development";
      const dev = pageCsp("/today").directives;
      expect(dev.get("script-src")).toContain("'unsafe-eval'");
      expect(dev.get("script-src")!.some((v) => v.startsWith("'nonce-"))).toBe(true);
      expect(dev.get("style-src")).toEqual(["'self'", "'unsafe-inline'", "https://accounts.google.com/gsi/style"]);
      (process.env as Record<string, string>).NODE_ENV = "production";
      const prod = pageCsp("/today").directives;
      expect(prod.get("script-src")).not.toContain("'unsafe-eval'");
      expect(prod.get("style-src")).not.toContain("'unsafe-inline'");
    } finally {
      (process.env as Record<string, string>).NODE_ENV = prev!;
    }
  });
});
