import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * SEC-6 against the production build (the standalone server, without Caddy):
 * request-body limits, the login limiter, the security headers the app sets
 * itself, the session and login cookies, the login nonce handed to Google,
 * and the SEC-4 follow-ups (no 'unsafe-eval', CSP on a 404 under /icon.*,
 * client-side navigation under the policy).
 */

const GIS = "https://accounts.google.com/gsi/client";

/** Google's script replaced by a fake that records what it was initialized with. */
async function fakeGoogle(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; (window.__gisInits ||= []).push(options); },
        renderButton(host) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Fake Google";
          button.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
          host.replaceChildren(button);
        },
      } } };`,
    }),
  );
}

const dbDownBase = () => {
  const url = process.env.E2E_DB_DOWN_BASE_URL;
  if (!url) throw new Error("global-setup exports E2E_DB_DOWN_BASE_URL");
  return url;
};

const EXPECTED_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin-allow-popups",
};

test.describe("security headers from the app itself", () => {
  test("are on pages, API responses, a 404 and static files; HSTS is left to Caddy", async ({ page, request }) => {
    await fakeGoogle(page);
    const login = await page.goto("/login");
    const script = await page.locator("script[src^='/_next/static/']").first().getAttribute("src");
    const responses = {
      "/login": login!.headers(),
      "/no-such-page": (await request.get("/no-such-page")).headers(),
      "/api/v1/health/live": (await request.get("/api/v1/health/live")).headers(),
      "/api/v1/auth/session (401)": (await request.get("/api/v1/auth/session")).headers(),
      [script!]: (await request.get(script!)).headers(),
    };
    for (const [path, headers] of Object.entries(responses)) {
      for (const [name, value] of Object.entries(EXPECTED_HEADERS)) expect(headers[name], `${path} ${name}`).toBe(value);
      expect(headers["strict-transport-security"], path).toBeUndefined();
      expect(headers["x-powered-by"], path).toBeUndefined();
    }
  });
});

test.describe("request bodies", () => {
  test("a signed-in write over 64 KB is refused with 413", async ({ page, context, baseURL }) => {
    await signIn(context);
    const headers = { origin: baseURL!, "content-type": "application/json", "idempotency-key": randomUUID() };
    const big = await page.request.patch("/api/v1/profile", { headers, data: JSON.stringify({ timezone: "a".repeat(70_000) }) });
    expect(big.status()).toBe(413);
    expect(await big.json()).toEqual({ error: { code: "payload_too_large", message: "The request body is too large." } });
    // A body under the limit reaches validation as before.
    const small = await page.request.patch("/api/v1/profile", { headers: { ...headers, "idempotency-key": randomUUID() }, data: JSON.stringify({ unknownKey: 1 }) });
    expect(small.status()).toBe(422);
  });

  // On the database-down server: its limiter is its own, so the limit reached here leaves the other tests' sign-ins alone.
  test("invalid and oversized login bodies count toward the login limit, then even a valid-looking one is 429", async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL: dbDownBase() });
    try {
      const headers = { origin: dbDownBase(), "content-type": "application/json" };
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) statuses.push((await api.post("/api/v1/auth/login", { headers, data: Buffer.from("{") })).status());
      for (let i = 0; i < 5; i += 1) statuses.push((await api.post("/api/v1/auth/login", { headers, data: JSON.stringify({ credential: "a".repeat(70_000) }) })).status());
      expect(statuses).toEqual([400, 400, 400, 400, 400, 413, 413, 413, 413, 413]);
      const blocked = await api.post("/api/v1/auth/login", { headers, data: JSON.stringify({ credential: "header.payload.signature" }) });
      expect(blocked.status()).toBe(429);
      expect((await blocked.json()).error.code).toBe("rate_limited");
    } finally {
      await api.dispose();
    }
  });
});

test.describe("cookies", () => {
  test("the session cookie is __Host-steadum_session: Secure, Path=/, no Domain", async ({ page, context, baseURL }) => {
    await signIn(context);
    const res = await page.request.post("/api/v1/auth/logout", { headers: { origin: baseURL! } });
    expect(res.status()).toBe(204);
    expect(res.headers()["set-cookie"]).toBe("__Host-steadum_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure");
  });

  test("/login gives the browser a login cookie, and Google is initialized with a nonce bound to it", async ({ page, context }) => {
    await fakeGoogle(page);
    const nonceReply = page.waitForResponse((r) => r.url().endsWith("/api/v1/auth/login-nonce"));
    const res = await page.goto("/login");
    expect((await res!.allHeaders())["set-cookie"]).toMatch(/^__Host-steadum_login=[\w-]{43}; Path=\/; Max-Age=3600; HttpOnly; SameSite=Lax; Secure$/);
    const { nonce } = (await (await nonceReply).json()) as { nonce: string };
    await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
    const inits = await page.evaluate(() => (window as unknown as { __gisInits: Array<{ nonce?: string }> }).__gisInits.map((o) => o.nonce));
    expect(inits.at(-1)).toBe(nonce);
    // The cookie is httpOnly (not readable by the page) and stored by the browser.
    expect(await page.evaluate(() => document.cookie)).not.toContain("steadum_login");
    const cookies = await context.cookies();
    expect(cookies.find((c) => c.name === "__Host-steadum_login")).toMatchObject({ httpOnly: true, secure: true, path: "/" });
  });

  test("the login page still gets its nonce and button while the database is down", async ({ browser }) => {
    const context = await browser.newContext({ baseURL: dbDownBase() });
    try {
      const page = await context.newPage();
      await fakeGoogle(page);
      await page.goto("/login");
      await expect(page.getByRole("button", { name: "Fake Google" })).toBeVisible();
      expect(await page.evaluate(() => (window as unknown as { __gisInits: Array<{ nonce?: string }> }).__gisInits.at(-1)?.nonce)).toMatch(/^[\w-]+\.[\w-]{43}$/);
    } finally {
      await context.close();
    }
  });
});

test.describe("CSP follow-ups (SEC-4)", () => {
  test("the production policy has no 'unsafe-eval'", async ({ page }) => {
    await fakeGoogle(page);
    for (const path of ["/login", "/no-such-page"]) {
      const res = await page.goto(path);
      const scriptSrc = res!.headers()["content-security-policy"]!.split(";").find((d) => d.trim().startsWith("script-src"))!;
      expect(scriptSrc, path).toContain("'strict-dynamic'");
      expect(scriptSrc, path).not.toContain("'unsafe-eval'");
      expect(scriptSrc, path).not.toContain("'unsafe-inline'");
    }
  });

  test("a 404 under /icon.* is a page with the policy; the real icons are served", async ({ request }) => {
    for (const path of ["/icon.php", "/icon.svg.bak", "/apple-icon.jpg"]) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(404);
      expect(res.headers()["content-type"], path).toContain("text/html");
      expect(res.headers()["content-security-policy"], path).toContain("'nonce-");
    }
    for (const path of ["/favicon.ico", "/icon.svg", "/icon.png", "/apple-icon.png"]) {
      expect((await request.get(path)).status(), path).toBe(200);
    }
  });

  test("moving between the five areas with the navigation links (client-side) reports no violation", async ({ page, context }) => {
    await fakeGoogle(page);
    await signIn(context);
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (/Content Security Policy/i.test(message.text())) consoleErrors.push(message.text());
    });
    await page.addInitScript(() => {
      const list: string[] = [];
      (window as unknown as { __cspViolations: string[] }).__cspViolations = list;
      document.addEventListener("securitypolicyviolation", (event) => list.push(`${event.effectiveDirective} ${event.blockedURI}`));
    });
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Set once on the first document: still there after every step, so each step was a client-side navigation.
    await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
    const nav = page.getByRole("navigation", { name: "メインナビゲーション" });
    for (const [name, path] of [["ワークアウト", "/workouts"], ["食事", "/meals"], ["進捗", "/progress"], ["設定", "/settings"], ["今日", "/today"]] as const) {
      await nav.getByRole("link", { name }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument), name).toBe(true);
    }
    expect(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
