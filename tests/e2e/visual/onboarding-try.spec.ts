import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { signUp } from "../support/login";
import { DAY, fixContributions, NOW, type Locale } from "./seed";

/**
 * Visual snapshots of the intro's try-it samples (ONB-6): the workout sample after one press and at its cap
 * (5 sets), and the meal sample after one press, at 390px and 1280px, in Japanese and English, at rest (reduced
 * motion). The clock is fixed at {@link NOW} (./seed.ts), and nothing the samples show is the user's data.
 * macOS only, as ./screens.spec.ts.
 */

test.skip(process.platform !== "darwin", "visual baselines are made and compared on macOS only (decisions B-062)");

/** As ./screens.spec.ts: at most 100 differing pixels, from a colour distance of 0.01. */
const MAX_DIFF_PIXELS = 100;
const PIXEL_THRESHOLD = 0.01;

const WIDTHS = [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 800 },
] as const;
const LOCALES: Locale[] = ["ja", "en"];

const COPY = {
  ja: { start: "はじめる", next: "次へ", addSet: "セットを追加", addFood: "オートミールを追加", meal: "食べたものは、今日の合計に" },
  en: { start: "Start", next: "Next", addSet: "Add set", addFood: "Add oatmeal", meal: "What you eat adds up for the day" },
} as const;

/** The whole page in one image, as ./onboarding.spec.ts takes it (the viewport grown to the page; nothing hovered or focused). */
async function snapshot(page: Page, name: string) {
  await waitForLayoutSettled(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const width = page.viewportSize()!.width;
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height });
  await waitForLayoutSettled(page);
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot(name, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: PIXEL_THRESHOLD });
}

for (const size of WIDTHS) {
  for (const locale of LOCALES) {
    const copy = COPY[locale];
    test.describe(`${size.name} ${size.width}px ${locale}`, () => {
      test.use({ viewport: { width: size.width, height: size.height }, timezoneId: "Asia/Tokyo", reducedMotion: "reduce" });

      test.beforeEach(async ({ page, context }) => {
        await page.clock.setFixedTime(NOW);
        await fixContributions(page);
        await signUp(context, { locale });
        await page.goto("/today");
        await page.getByRole("button", { name: copy.start, exact: true }).click();
      });

      const todayMark = (page: Page) => page.locator(".onb-preview .ui-grid__mark[data-today]");
      const add = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

      test("onboarding try-it: the workout sample after one press and at its cap", async ({ page }) => {
        await add(page, copy.addSet).click();
        await expect(page.locator(".onb-try__rows > li")).toHaveCount(1);
        await expect(todayMark(page)).toHaveAttribute("data-date", DAY);
        await snapshot(page, `onboarding-try-workout-${size.name}-${locale}.png`);
        await page.setViewportSize({ width: size.width, height: size.height });
        for (let press = 0; press < 4; press += 1) await add(page, copy.addSet).click();
        await expect(add(page, copy.addSet)).toHaveAttribute("aria-disabled", "true");
        await expect(todayMark(page)).toHaveAttribute("data-level", "2");
        await snapshot(page, `onboarding-try-workout-cap-${size.name}-${locale}.png`);
      });

      test("onboarding try-it: the meal sample after one press", async ({ page }) => {
        await page.getByRole("button", { name: copy.next, exact: true }).click();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.meal);
        await add(page, copy.addFood).click();
        await expect(todayMark(page)).toHaveAttribute("data-level", "1");
        await expect(todayMark(page)).toHaveAttribute("data-date", DAY);
        await snapshot(page, `onboarding-try-meal-${size.name}-${locale}.png`);
      });
    });
  }
}
