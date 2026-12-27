import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { fixContributions, NOW, seedOwner, type Locale } from "./seed";

/**
 * Visual snapshots of DESIGN.md Layers (DESIGN-3): the chrome over scrolled content at 390px and the
 * scrim behind the meal dialog (a sheet at 390px, centered at 1280px), in Japanese and English. Unlike
 * ./screens.spec.ts these are viewport images, so content passes under the translucent layers. Same
 * data, clock and tolerances as ./screens.spec.ts (macOS only, B-062).
 */

test.skip(process.platform !== "darwin", "visual baselines are made and compared on macOS only (decisions B-062)");

const MAX_DIFF_PIXELS = 100;
const PIXEL_THRESHOLD = 0.01;
const LOCALES: Locale[] = ["ja", "en"];

/** The viewport as it is, once fonts, layout and every transition have settled. */
async function snapshot(page: Page, name: string) {
  await waitForLayoutSettled(page);
  await page.mouse.move(0, 0);
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
  await expect(page).toHaveScreenshot(name, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: PIXEL_THRESHOLD });
}

for (const locale of LOCALES) {
  test.describe(`layers ${locale}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(NOW);
      await fixContributions(page);
    });

    test("390px: the top bar and bottom navigation over scrolled content", async ({ page, context }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await seedOwner(page, context, locale);
      await page.goto("/today");
      await expect(page.locator(".td-maps [data-level='4']").first()).toBeVisible();
      await waitForLayoutSettled(page);
      await page.evaluate(() => window.scrollTo(0, 420));
      await snapshot(page, `layers-scrolled-mobile-${locale}.png`);
    });

    for (const viewport of [
      { name: "mobile", width: 390, height: 844 },
      { name: "desktop", width: 1280, height: 800 },
    ]) {
      test(`${viewport.width}px: the meal dialog over its scrim`, async ({ page, context }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await seedOwner(page, context, locale);
        await page.goto("/meals");
        await expect(page.locator(".ml-meal .ui-list-row").first()).toBeVisible();
        await page.getByRole("button", { name: locale === "en" ? "Add to Breakfast" : "朝食に追加", exact: true }).first().click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await snapshot(page, `dialog-${viewport.name}-${locale}.png`);
      });
    }
  });
}
