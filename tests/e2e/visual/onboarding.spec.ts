import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { signUp } from "../support/login";
import { DAY, fixContributions, NOW, type Locale } from "./seed";

/**
 * Visual snapshots of the first-run intro (ONB-4; moved here from ./screens.spec.ts): step 1 unanswered and
 * with Meals, step 4 and step 5 with Both and with Meals, at 390px and 1280px, in Japanese and English, at rest
 * (reduced motion). The clock is fixed at {@link NOW} and the maps' data with it (./seed.ts), and the browser's
 * zone is the owner's default, so the time-zone step saves nothing. macOS only, as ./screens.spec.ts.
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

const NB = String.fromCharCode(160);
const COPY = {
  ja: { start: "はじめる", next: "次へ", meals: "食事", workouts: "ワークアウト", welcome: "セットも食事も、数秒で記録", timeZone: `1${NB}日の区切りを確認`, finish: `記録した日が、1${NB}マスずつ埋まる`, day: "2026/06/15(月)" },
  en: { start: "Start", next: "Next", meals: "Meals", workouts: "Workouts", welcome: "Log a set or a meal in seconds", timeZone: "Check when your day starts", finish: "Each day you log fills a square", day: "2026/06/15 (Mon)" },
} as const;

/** The whole page in one image, as ./screens.spec.ts takes it (the viewport grown to the page; nothing hovered or focused). */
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

      test.beforeEach(async ({ page }) => {
        await page.clock.setFixedTime(NOW);
        await fixContributions(page);
      });

      const heading = (page: Page) => page.getByRole("heading", { level: 1 });
      const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

      test("onboarding step 1, unanswered, with Meals and with Workouts", async ({ page, context }) => {
        await signUp(context, { locale });
        await page.goto("/today");
        await expect(heading(page)).toHaveText(copy.welcome);
        await expect(page.locator(".onb-preview .ui-grid__mark[data-today]")).toHaveCount(2);
        await expect(page.locator(".onb-caption")).toContainText(copy.day);
        await snapshot(page, `onboarding-welcome-${size.name}-${locale}.png`);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.getByRole("radio", { name: copy.meals, exact: true }).check();
        await expect(page.locator(".onb-preview .ui-grid__mark[data-today]")).toHaveCount(1);
        await snapshot(page, `onboarding-welcome-meals-${size.name}-${locale}.png`);
        // The longest label checked: its ✓ takes no width from it, so 「ワークアウト」 stays one line.
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.getByRole("radio", { name: copy.workouts, exact: true }).check();
        await expect(page.locator(".onb-preview .ui-grid__mark[data-today]")).toHaveCount(1);
        await snapshot(page, `onboarding-welcome-workouts-${size.name}-${locale}.png`);
      });

      test("onboarding step 4", async ({ page, context }) => {
        await signUp(context, { locale });
        await page.goto("/today");
        await press(page, copy.start);
        await press(page, copy.next);
        await press(page, copy.next);
        await expect(heading(page)).toHaveText(copy.timeZone);
        await expect(page.locator(".onb-tz__row")).toContainText(copy.day);
        await expect(page.locator(".onb-preview .ui-grid__mark[data-today]")).toHaveAttribute("data-date", DAY);
        await snapshot(page, `onboarding-time-zone-${size.name}-${locale}.png`);
      });

      for (const focus of ["both", "meals"] as const) {
        test(`onboarding step 5, ${focus}`, async ({ page, context }) => {
          await signUp(context, { locale });
          await page.goto("/today");
          if (focus === "meals") await page.getByRole("radio", { name: copy.meals, exact: true }).check();
          await press(page, copy.start);
          for (let step = 2; step < 5; step += 1) await press(page, copy.next);
          await expect(heading(page)).toHaveText(copy.finish);
          await expect(page.locator(".onb-preview .ui-grid__mark[data-today]")).toHaveAttribute("data-date", DAY);
          await snapshot(page, `onboarding-finish-${focus}-${size.name}-${locale}.png`);
        });
      }
    });
  }
}
