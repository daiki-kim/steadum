import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import type { BrowserContext, Response } from "@playwright/test";

import { expect, test } from "../fixtures";
import { GIS_SCRIPT, guardContext, isLocalUrl, isLoopbackAddress, settleNetworkChecks, unguardedBrowserUse } from "./network-guard";

/**
 * FIX-38: `make verify` gives the same result offline. Every E2E browser
 * context (the test's own and any `browser.newContext()`) stops requests to a
 * host other than this machine and records them; a test that made one fails at
 * teardown. Google's sign-in script, the one outside script the app loads, is
 * answered by an inert stand-in unless the spec routes it itself.
 */

const OUTSIDE = "https://example.com/fix-38-guard";

test("a request of the test's own page to a host other than this machine is stopped and recorded", async ({ page, networkViolations }) => {
  const error = await page.goto(OUTSIDE).then(() => null, (reason: unknown) => reason);
  expect(String(error)).toContain("ERR_BLOCKED_BY_CLIENT");
  expect(networkViolations.splice(0)).toEqual([`GET ${OUTSIDE}`]);
});

test("a context the test makes itself is guarded the same way", async ({ browser, networkViolations }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const error = await page.goto(OUTSIDE).then(() => null, (reason: unknown) => reason);
  expect(String(error)).toContain("ERR_BLOCKED_BY_CLIENT");
  await context.close();
  expect(networkViolations.splice(0)).toEqual([`GET ${OUTSIDE}`]);
});

test("a test that sent a request off this machine fails, even when it did not look at the result", async ({ page }) => {
  // Expected to fail: the guard's teardown check is what makes it fail.
  test.fail();
  await page.goto(OUTSIDE).catch(() => undefined);
});

test("the sign-in screen gets an inert Google button without any request leaving this machine", async ({ page, networkViolations }) => {
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.url() === GIS_SCRIPT) scripts.push(request.url());
  });
  await page.goto("/login");
  await expect(page.getByTestId("e2e-gis-stub")).toBeVisible();
  await expect(page.locator(".login-google[aria-busy]")).toHaveCount(0);
  expect(scripts).toEqual([GIS_SCRIPT]);
  expect(networkViolations).toEqual([]);
});

test("a spec's own route for Google's script wins over the stand-in", async ({ page }) => {
  await page.route(GIS_SCRIPT, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: { initialize() {}, renderButton(host) { const b = document.createElement("button"); b.type = "button"; b.textContent = "Spec Google"; host.append(b); } } } };`,
    }),
  );
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Spec Google" })).toBeVisible();
  await expect(page.getByTestId("e2e-gis-stub")).toHaveCount(0);
});

test("only this machine counts as local", () => {
  for (const url of ["http://127.0.0.1:3000/today", "http://localhost:4000/", "https://app.localhost/", "http://[::1]:3000/", "http://127.8.9.10/", "ws://127.0.0.1:3000/_next/webpack-hmr", "data:text/plain,x", "blob:http://127.0.0.1:3000/1", "about:blank"]) {
    expect(isLocalUrl(url), url).toBe(true);
  }
  for (const url of [GIS_SCRIPT, "https://www.googleapis.com/oauth2/v3/certs", "http://192.168.1.2:3000/", "http://10.0.0.1/", "https://localhost.example.com/", "http://127.0.0.1.example.com/", "wss://example.com/", "not a url"]) {
    expect(isLocalUrl(url), url).toBe(false);
  }
  for (const address of ["127.0.0.1", "127.0.1.1", "::1", "::ffff:127.0.0.1", "[::1]"]) expect(isLoopbackAddress(address), address).toBe(true);
  for (const address of ["142.250.196.110", "192.168.1.2", "2404:6800:4004::200e", "::ffff:8.8.8.8", ""]) expect(isLoopbackAddress(address), address).toBe(false);
});

/** Every TypeScript source under tests/e2e: specs and the helpers they call (support/, per-area support.ts). */
function e2eSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "__screenshots__" ? [] : e2eSources(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

/** A context that records the response listener guardContext adds, so a test can hand it a response. */
function fakeContext() {
  const listeners: Array<(response: Response) => void> = [];
  const context = {
    route: async () => undefined,
    routeWebSocket: async () => undefined,
    on: (event: string, listener: (response: Response) => void) => {
      if (event === "response") listeners.push(listener);
    },
  } as unknown as BrowserContext;
  return { context, respond: (response: Response) => listeners.forEach((listener) => listener(response)) };
}

/** A response from a server off this machine (TEST-NET-3) whose address is known only after `ms`. */
function lateOutsideResponse(ms: number): Response {
  return {
    url: () => "https://example.com/late",
    request: () => ({ method: () => "GET" }),
    serverAddr: () => new Promise((resolve) => setTimeout(() => resolve({ ipAddress: "203.0.113.7", port: 443 }), ms)),
  } as unknown as Response;
}

test("an outside server address that is known only late is recorded once the checks have settled", async () => {
  const violations: string[] = [];
  const { context, respond } = fakeContext();
  await guardContext(context, violations);
  respond(lateOutsideResponse(100));
  expect(violations, "the address is not known yet").toEqual([]);
  await settleNetworkChecks(violations);
  expect(violations).toEqual(["GET https://example.com/late answered by 203.0.113.7"]);
});

test("a test whose last response came from off this machine fails, though its address was known only after the test body ended", async ({ networkViolations }) => {
  // Expected to fail: the teardown check waits for the address check before it reads the violations.
  test.fail();
  const { context, respond } = fakeContext();
  await guardContext(context, networkViolations);
  respond(lateOutsideResponse(300));
});

test("every E2E spec and helper gets its browser and requests through the guarded fixtures", () => {
  const root = join(import.meta.dirname, "..");
  // The guard itself: the fixtures that wrap Playwright's `test`, the detector, and this spec's planted cases.
  const guard = new Set([join(root, "fixtures.ts"), join(root, "support", "network-guard.ts"), import.meta.filename]);
  const sources = e2eSources(root).filter((path) => !guard.has(path));
  expect(sources.filter((path) => path.includes(`${join(root, "support")}/`) && !/\.(dev-)?spec\.ts$/.test(path)).length, "the scan reads the support helpers").toBeGreaterThanOrEqual(5);
  const findings = sources.flatMap((path) => unguardedBrowserUse(readFileSync(path, "utf8")).map((finding) => `${relative(root, path)}: ${finding}`));
  // Node-only checks (no browser) may use Playwright's own `test`.
  expect(findings).toEqual(["support/google-credential.spec.ts: imports test from @playwright/test"]);
  // The detector catches each way around the guard.
  expect(unguardedBrowserUse('import { expect, test } from "@playwright/test";')).toEqual(["imports test from @playwright/test"]);
  expect(unguardedBrowserUse("import { test as base, expect } from '@playwright/test';")).toEqual(["imports test from @playwright/test"]);
  expect(unguardedBrowserUse('import * as pw from "@playwright/test";')).toEqual(["unparsed @playwright/test import"]);
  expect(unguardedBrowserUse('const { test } = await import("@playwright/test");')).toEqual(["unparsed @playwright/test import"]);
  expect(unguardedBrowserUse('import("@playwright/test").test("x", () => {});')).toEqual(["unparsed @playwright/test import"]);
  expect(unguardedBrowserUse('const cut = (route: import("@playwright/test").Route) => route.abort();')).toEqual([]);
  expect(unguardedBrowserUse('import {\n  expect,\n  test,\n} from "@playwright/test";')).toEqual(["imports test from @playwright/test"]);
  expect(unguardedBrowserUse("const page = await browser.newPage();")).toEqual(["browser.newPage()"]);
  expect(unguardedBrowserUse("const b = await chromium.launch();")).toEqual(["launches a browser"]);
  expect(unguardedBrowserUse("await chromium.launchPersistentContext(dir);")).toEqual(["launches a browser"]);
  expect(unguardedBrowserUse('import type { Page } from "@playwright/test";\nimport { expect, test } from "../fixtures";')).toEqual([]);
  // An API request context reaches no route, so it may only be pointed at this machine.
  expect(unguardedBrowserUse('const api = await playwright.request.newContext({ baseURL: "https://api.example.com" });')).toEqual(["request.newContext() to https://api.example.com"]);
  expect(unguardedBrowserUse("const api = await request.newContext({\n  extraHTTPHeaders: { a: f(1) },\n  baseURL: `http://10.0.0.1:3000`,\n});")).toEqual(["request.newContext() to http://10.0.0.1:3000"]);
  expect(unguardedBrowserUse("const make = playwright.request.newContext;")).toEqual(["unparsed request.newContext"]);
  expect(unguardedBrowserUse('const api = await playwright.request.newContext({ baseURL: "http://127.0.0.1:3000" });')).toEqual([]);
  expect(unguardedBrowserUse("const api = await playwright.request.newContext({ baseURL: process.env.E2E_DB_DOWN_BASE_URL });")).toEqual([]);
});
