import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { expect, test } from "../fixtures";
import { GIS_SCRIPT, isLocalUrl, isLoopbackAddress, unguardedBrowserUse } from "./network-guard";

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

function specFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "__screenshots__" ? [] : specFiles(path);
    return /\.(dev-)?spec\.ts$/.test(name) ? [path] : [];
  });
}

test("every E2E spec gets its browser through the guarded fixtures", () => {
  const root = join(import.meta.dirname, "..");
  const findings = specFiles(root)
    .filter((path) => path !== import.meta.filename)
    .flatMap((path) => unguardedBrowserUse(readFileSync(path, "utf8")).map((finding) => `${relative(root, path)}: ${finding}`));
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
});
