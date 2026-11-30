import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * QA-2: a URL that names no page (an impossible date, an unknown path) shows
 * the app's own "not found" screen in the app's language, with a way home,
 * instead of Next's default English 404. Signed in, the screen keeps the app
 * frame (navigation); signed out, it stands alone.
 */

const COPY = {
  ja: { title: "ページが見つかりません", home: "ホームへ" },
  en: { title: "Page not found", home: "Go to home" },
} as const;

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function setProfileLocale(page: Page, locale: "ja" | "en") {
  const current = await page.request.get("/api/v1/profile");
  const { version } = (await current.json()) as { version: number };
  const res = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version, locale } });
  expect(res.status()).toBe(200);
}

async function expectNotFound(page: Page, locale: "ja" | "en") {
  const heading = page.getByRole("heading", { level: 1, name: COPY[locale].title });
  await expect(heading).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  // Next's default page says "This page could not be found."
  await expect(page.getByText("This page could not be found")).toHaveCount(0);
  const home = page.getByRole("link", { name: COPY[locale].home, exact: true });
  await expect(home).toBeVisible();
  await expect(home).toHaveAttribute("href", "/today");
  return home;
}

for (const locale of ["ja", "en"] as const) {
  test.describe(`not found (${locale})`, () => {
    test(`an impossible date under workouts and meals shows the not-found screen in the shell, and home leads to Today (${locale})`, async ({ page, context }) => {
      await signIn(context);
      await setProfileLocale(page, locale);
      const paths = ["/workouts/2026-02-30", "/meals/2026-02-30", "/meals/not-a-date"];
      for (const path of paths) {
        const response = await page.goto(path);
        expect(response?.status(), path).toBe(404);
        await expectNotFound(page, locale);
        // Signed in, the app frame stays: the five areas are one tap away.
        await expect(page.locator(".ui-bottom-nav, .ui-sidebar").filter({ visible: true }).first()).toBeVisible();
        // …and the screen sits in the frame's main, not as a second full-height page.
        await expect(page.locator("main")).toHaveCount(1);
      }
      // First with nothing of Today loaded yet (this order caught a Meals layout that pulled in the whole
      // feature, UX-10): home leads to Today.
      await (await expectNotFound(page, locale)).click();
      await expect(page).toHaveURL(/\/today$/);
      // …and from each of them, so a soft-navigation regression under /workouts is caught as well.
      for (const path of paths) {
        await page.goto(path);
        await (await expectNotFound(page, locale)).click();
        await expect(page, path).toHaveURL(/\/today$/);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      }
    });

    test(`an unknown path shows the not-found screen signed in (${locale})`, async ({ page, context }) => {
      await signIn(context);
      await setProfileLocale(page, locale);
      for (const path of ["/no-such-page", "/workouts/2026-01-01/extra"]) {
        const response = await page.goto(path);
        expect(response?.status(), path).toBe(404);
        await expectNotFound(page, locale);
      }
    });

    test(`an unknown path shows the not-found screen signed out, and home leads to sign-in (${locale})`, async ({ page, context, baseURL }) => {
      await context.addCookies([{ name: "steadum_locale", value: locale, url: baseURL! }]);
      const response = await page.goto("/no-such-page");
      expect(response?.status()).toBe(404);
      const home = await expectNotFound(page, locale);
      await expect(page.locator("main")).toHaveCount(1);
      await home.click();
      await expect(page).toHaveURL(/\/login$/);
    });
  });
}

test("the not-found screen fits a 390px screen without horizontal overflow", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(context);
  await setProfileLocale(page, "en");
  await page.goto("/meals/2026-02-30");
  await expectNotFound(page, "en");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
