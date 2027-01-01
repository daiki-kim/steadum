import type { BrowserContext, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

import { fakeGoogleFrame } from "./fake-google";

/**
 * On a phone, a control scrolled into view at its nearest edge (Tab focus
 * included) is never left behind the bottom navigation (FIX-23, WCAG 2.4.11):
 * every screen under the navigation keeps scroll padding for it.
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

const COPY = {
  ja: { height: "身長(任意)", start: "退会の手続きを始める", google: "Google で本人確認" },
  en: { height: "Height (optional)", start: "Start account deletion", google: "Confirm with Google" },
} as const;

/** Signs in and opens a Settings page (DESIGN-6): the BMR・TDEE page (the most fields) or the withdrawal. */
async function openSettings(page: Page, context: BrowserContext, locale: "ja" | "en", path: "/settings/metabolism" | "/settings/delete-account" = "/settings/delete-account") {
  const me = await signIn(context);
  if (locale === "en") {
    await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${me.userId}`;
    await context.addCookies([{ name: "steadum_locale", value: "en", url: process.env.E2E_BASE_URL! }]);
  }
  await page.goto(path);
  if (path === "/settings/metabolism") await expect(page.getByLabel(COPY[locale].height, { exact: true })).toBeVisible();
  else await expect(page.getByTestId("account-deletion")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
}

/** Tabs through the main region from its top; every focused control's bottom edge stays above the navigation. */
async function walkWithTab(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator("main").focus();
  const seen: string[] = [];
  let scrolled = false;
  let google = false;
  for (let i = 0; i < 80; i += 1) {
    const before = await page.evaluate(() => window.scrollY);
    await page.keyboard.press("Tab");
    const at = await edges(page);
    if (!at.inMain) break;
    if ((await page.evaluate(() => window.scrollY)) > before) scrolled = true;
    if (at.google) google = true;
    seen.push(at.name);
    expect(at.bottom, `${at.name} after ${seen.length} Tabs`).toBeLessThanOrEqual(at.nav);
  }
  return { seen, scrolled, google };
}

/** The withdrawal's re-authentication step, open with the fake Google button in it. */
async function openReauth(page: Page, locale: "ja" | "en") {
  const card = page.getByTestId("account-deletion");
  await card.getByRole("button", { name: COPY[locale].start }).click();
  await expect(card.getByRole("group", { name: COPY[locale].google })).not.toHaveAttribute("aria-busy", "true");
  await expect(card.getByRole("button", { name: "Fake Google" })).toBeVisible();
}

/** The focused element's (or `selector`'s) bottom edge and the bottom navigation's top edge, in viewport pixels. */
async function edges(page: Page, selector?: string) {
  return page.evaluate((sel) => {
    const el = sel ? document.querySelector(sel) : document.activeElement;
    return {
      bottom: el?.getBoundingClientRect().bottom ?? 0,
      nav: document.querySelector(".ui-bottom-nav")!.getBoundingClientRect().top,
      inMain: !!el?.closest("main"),
      google: el?.textContent === "Fake Google",
      name: el ? `${el.tagName.toLowerCase()}#${el.id}.${el.className}` : "none",
    };
  }, selector);
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [320, 390]) {
    test(`${width}×600: every control reached with Tab is clear of the bottom navigation (${locale})`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 600 });
      await fakeGoogleFrame(page);
      // The page with the most fields: the walk goes through every one of them, and the page scrolls on the way.
      await openSettings(page, context, locale, "/settings/metabolism");
      const fields = await walkWithTab(page);
      // The back link, 体重を記録 and the four inputs at least.
      expect(fields.seen.length).toBeGreaterThanOrEqual(6);
      expect(fields.scrolled).toBe(true);

      // The withdrawal with its re-authentication step open, so its Google button is in the Tab order too.
      await page.goto("/settings/delete-account");
      await openReauth(page, locale);
      const deletion = await walkWithTab(page);
      expect(deletion.seen.length).toBeGreaterThanOrEqual(3);
      expect(deletion.google).toBe(true);
    });
  }

  test(`390×300: the Google re-authentication frame scrolled to at its nearest edge is clear of the bottom navigation (${locale})`, async ({ page, context }) => {
    // The withdrawal has its own page (DESIGN-6), so the frame is below the fold only on a short screen (a phone held sideways).
    await page.setViewportSize({ width: 390, height: 300 });
    await fakeGoogleFrame(page);
    await openSettings(page, context, locale);
    await openReauth(page, locale);

    // From the top of the page the frame is below the fold: a nearest-edge scroll brings its bottom edge up.
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await edges(page, "[data-testid=gis-frame]")).bottom).toBeGreaterThan(300);
    await page.getByTestId("gis-frame").evaluate((frame) => frame.scrollIntoView({ block: "nearest", inline: "nearest" }));
    const frame = await edges(page, "[data-testid=gis-frame]");
    expect(frame.bottom).toBeLessThanOrEqual(frame.nav);
    // Nothing is painted over its bottom corners.
    const covered = await page.getByTestId("gis-frame").evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [box.left + 1, box.right - 1].filter((x) => !el.contains(document.elementFromPoint(x, box.bottom - 1))).length;
    });
    expect(covered).toBe(0);
  });
}

test("the padding is the navigation's height plus a gap below 1024px, and none from 1024px where the navigation is hidden", async ({ page, context }) => {
  const padding = () => page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBottom);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSettings(page, context, "ja");
  await expect(page.locator(".ui-bottom-nav")).toBeHidden();
  expect(await padding()).toBe("auto");
  await page.setViewportSize({ width: 1024, height: 800 });
  expect(await padding()).toBe("auto");
  await page.setViewportSize({ width: 1023, height: 800 });
  // 64px navigation + 16px gap (no safe-area inset in the test browser).
  await expect.poll(padding).toBe("80px");
});
