import { randomUUID } from "node:crypto";

import type { BrowserContext, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * On a phone, a control scrolled into view at its nearest edge by keyboard focus is never left under the
 * sticky header (Shift+Tab, going up) or under the floating create button (Tab, going down) on the list
 * screens whose only bar is that button (FIX-24, WCAG 2.4.11). From 1024px neither bar is shown and no
 * scroll padding is set.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });
const ROWS = 14;

/** Enough rows of the user's own to scroll a 600px-high phone screen several times. */
async function seed(page: Page, screen: Screen) {
  if (screen === "templates") {
    const { items } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string }[] };
    for (let i = 1; i <= ROWS; i += 1) {
      const response = await page.request.post("/api/v1/workout-templates", { headers: headers(), data: { name: `Scroll ${i}`, exerciseIds: [items[0]!.id] } });
      expect(response.status()).toBe(201);
    }
  }
  if (screen === "menus") {
    const { items } = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string }[] };
    for (let i = 1; i <= ROWS; i += 1) {
      const response = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name: `Scroll ${i}`, items: [{ foodId: items[0]!.id, quantity: 100 }] } });
      expect(response.status()).toBe(201);
    }
  }
  // Exercises and foods list the common catalog as well as the user's own: already longer than the screen.
}

const SCREENS = { exercises: "/workouts/exercises", foods: "/meals/foods", menus: "/meals/menus", templates: "/workouts/templates" } as const;
type Screen = keyof typeof SCREENS;

async function open(page: Page, context: BrowserContext, screen: Screen, locale: "ja" | "en") {
  const me = await signIn(context);
  if (locale === "en") {
    await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${me.userId}`;
    await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
  }
  await seed(page, screen);
  await page.goto(SCREENS[screen]);
  await expect(page.locator("main .ui-floating-action")).toBeVisible();
  // The list has come in: many links in the page body.
  await expect.poll(() => page.locator("main li a, main li button").count()).toBeGreaterThan(10);
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
}

/** The focused element's box, the header's bottom edge, the floating button's top edge and the navigation's top edge, in viewport pixels. */
async function edges(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    const box = el?.getBoundingClientRect();
    const fab = document.querySelector("main .ui-floating-action")!;
    return {
      top: box?.top ?? 0,
      bottom: box?.bottom ?? 0,
      header: document.querySelector(".ui-mobile-header")!.getBoundingClientRect().bottom,
      fab: fab.getBoundingClientRect().top,
      nav: document.querySelector(".ui-bottom-nav")!.getBoundingClientRect().top,
      isFab: !!el && fab.contains(el),
      inMain: !!el?.closest("main"),
      name: el ? `${el.tagName.toLowerCase()}.${el.className} ${(el.textContent ?? "").slice(0, 30)}` : "none",
    };
  });
}

for (const screen of Object.keys(SCREENS) as Screen[]) {
  for (const locale of ["ja", "en"] as const) {
    test(`390×600 ${screen}: Tab never stops under the floating create button, Shift+Tab never under the header (${locale})`, async ({ page, context }) => {
      await page.setViewportSize({ width: 390, height: 600 });
      await open(page, context, screen, locale);

      // Down the page with Tab, from the top.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator("main").focus();
      let down = 0;
      let scrolledDown = false;
      for (let i = 0; i < 120; i += 1) {
        const before = await page.evaluate(() => window.scrollY);
        await page.keyboard.press("Tab");
        const at = await edges(page);
        if (!at.inMain) break;
        if ((await page.evaluate(() => window.scrollY)) > before) scrolledDown = true;
        down += 1;
        if (at.isFab) continue;
        expect(at.bottom, `${at.name} after ${down} Tabs`).toBeLessThanOrEqual(at.fab);
        expect(at.bottom, `${at.name} after ${down} Tabs`).toBeLessThanOrEqual(at.nav);
      }
      expect(down).toBeGreaterThan(10);
      expect(scrolledDown).toBe(true);

      // Up the page with Shift+Tab, from the bottom.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      // The last control of the page body (the floating button comes first in the order, with the page header).
      await page.evaluate(() => {
        const controls = [...document.querySelectorAll<HTMLElement>("main a[href], main button:not([disabled]), main input, main select, main textarea, main summary")];
        controls.at(-1)!.focus();
      });
      let up = 0;
      let scrolledUp = false;
      for (let i = 0; i < 120; i += 1) {
        const before = await page.evaluate(() => window.scrollY);
        await page.keyboard.press("Shift+Tab");
        const at = await edges(page);
        if (!at.inMain) break;
        if ((await page.evaluate(() => window.scrollY)) < before) scrolledUp = true;
        up += 1;
        expect(at.top, `${at.name} after ${up} Shift+Tabs`).toBeGreaterThanOrEqual(at.header);
      }
      expect(up).toBeGreaterThan(10);
      expect(scrolledUp).toBe(true);
    });
  }
}

test("the paddings are set below 1024px only: the header's height plus a gap on top, the button and the navigation below", async ({ page, context }) => {
  const padding = () => page.evaluate(() => ({ top: getComputedStyle(document.documentElement).scrollPaddingTop, bottom: getComputedStyle(document.documentElement).scrollPaddingBottom }));
  await page.setViewportSize({ width: 1023, height: 800 });
  await open(page, context, "exercises", "ja");
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(page.locator(".ui-mobile-header")).toBeHidden();
  await expect.poll(padding).toEqual({ top: "auto", bottom: "auto" });
  await page.setViewportSize({ width: 1023, height: 800 });
  await expect(page.locator(".ui-mobile-header")).toBeVisible();
  // 56px header + 16px gap; 64px navigation + 44px button + 2 × 16px gaps (no safe-area inset in the test browser).
  await expect.poll(padding).toEqual({ top: "72px", bottom: "140px" });
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect.poll(padding).toEqual({ top: "auto", bottom: "auto" });
});

test("a screen with no floating button keeps the navigation's padding alone below 1024px (Settings)", async ({ page, context }) => {
  await page.setViewportSize({ width: 1023, height: 800 });
  await signIn(context);
  await page.goto("/settings");
  await expect(page.locator(".ui-mobile-header")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => ({ top: getComputedStyle(document.documentElement).scrollPaddingTop, bottom: getComputedStyle(document.documentElement).scrollPaddingBottom })))
    .toEqual({ top: "72px", bottom: "80px" });
});
