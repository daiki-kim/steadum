import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { signIn } from "./support/login";

/**
 * BRAND-1: the logo D "Calm Pulse" (PO 2026-11-29). Its icons follow the App
 * Router file conventions and are served without a session (the login screen
 * and the browser's own favicon request have none). In the app, the mark's flat
 * lines take the text color and only the peak the primary accent; the wordmark
 * is in the text color, not green.
 */

const TEXT = "rgb(249, 249, 253)"; // --color-text #f9f9fd
const PRIMARY = "rgb(95, 184, 141)"; // --color-primary #5fb88d

async function expectBrand(page: Page, scope: string, markSize: number) {
  const brand = page.locator(scope);
  await expect(brand).toBeVisible();
  const mark = brand.locator("svg.ui-logo__mark");
  await expect(mark).toBeVisible();
  const box = (await mark.boundingBox())!;
  expect([Math.round(box.width), Math.round(box.height)]).toEqual([markSize, markSize]);
  await expect(brand.locator(".ui-logo__wordmark")).toHaveText("Steadum");
  await expect(brand.locator(".ui-logo__wordmark")).toBeVisible();
  const colors = await brand.evaluate((el) => ({
    lines: [...el.querySelectorAll("path.ui-logo__line")].map((p) => getComputedStyle(p).stroke),
    peak: [...el.querySelectorAll("path.ui-logo__peak")].map((p) => getComputedStyle(p).stroke),
    word: getComputedStyle(el.querySelector(".ui-logo__wordmark")!).color,
  }));
  expect(colors).toEqual({ lines: [TEXT, TEXT], peak: [PRIMARY], word: TEXT });
  // The wordmark sits right beside the mark (the 10px gap), vertically centered on it.
  const word = (await brand.locator(".ui-logo__wordmark").boundingBox())!;
  expect(Math.round(word.x - (box.x + box.width))).toBe(10);
  expect(Math.abs(word.y + word.height / 2 - (box.y + box.height / 2))).toBeLessThanOrEqual(1);
}

test("the head links the SVG, PNG and Apple icons, and each is served without a session", async ({ page }) => {
  await page.goto("/login");
  const links = await page.locator('head link[rel="icon"], head link[rel="apple-touch-icon"]').evaluateAll((els) =>
    els.map((el) => ({ rel: el.getAttribute("rel"), path: new URL((el as HTMLLinkElement).href).pathname, type: el.getAttribute("type"), sizes: el.getAttribute("sizes") })),
  );
  // `sizes="any"` on the SVG makes browsers that read SVG icons prefer it over the 32px bitmaps.
  expect(links).toEqual([
    { rel: "icon", path: "/favicon.ico", type: "image/x-icon", sizes: "32x32" },
    { rel: "icon", path: "/icon.png", type: "image/png", sizes: "32x32" },
    { rel: "icon", path: "/icon.svg", type: "image/svg+xml", sizes: "any" },
    { rel: "apple-touch-icon", path: "/apple-icon.png", type: "image/png", sizes: "180x180" },
  ]);
  for (const [path, type] of [
    ["/icon.svg", "image/svg+xml"],
    ["/icon.png", "image/png"],
    ["/apple-icon.png", "image/png"],
    ["/favicon.ico", "image/x-icon"],
  ] as const) {
    const response = await page.request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-type"], path).toContain(type);
  }
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(0);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test(`login shows the mark and the wordmark at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/login");
    // The card is centered, so it moves while Google's button (its nonce and script) loads: measure once that settled.
    await expect(page.locator(".login-google[aria-busy]")).toHaveCount(0);
    await expectBrand(page, ".login-brand", 32);
  });
}

test("the mobile header and the sidebar show the mark and the wordmark", async ({ page, context }) => {
  await signIn(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/today");
  await expectBrand(page, ".ui-mobile-header .ui-brand", 24);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expectBrand(page, ".ui-sidebar .ui-brand", 28);
  await expect(page.locator(".ui-sidebar .ui-logo__caption")).toHaveText("記録を、静かに積み上げる");
});

test("the sidebar's English tagline stays on one line under the mark and the wordmark", async ({ page, context }) => {
  await signIn(context);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/today");
  const headers = { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() };
  const changed = await page.request.patch("/api/v1/profile", { data: { version: 1, locale: "en" }, headers });
  expect(changed.ok(), await changed.text()).toBe(true);
  await page.reload();
  const caption = page.locator(".ui-sidebar .ui-logo__caption");
  await expect(caption).toHaveText("Steady records, real momentum");
  await expect(caption).toBeVisible();
  const lineHeight = await caption.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  const box = (await caption.boundingBox())!;
  expect(box.height).toBeLessThan(lineHeight * 1.5);
  // Under the mark: it starts where the mark starts, below it.
  const mark = (await page.locator(".ui-sidebar svg.ui-logo__mark").boundingBox())!;
  expect(Math.round(box.x)).toBe(Math.round(mark.x));
  expect(box.y).toBeGreaterThanOrEqual(mark.y + mark.height - 1);
});
