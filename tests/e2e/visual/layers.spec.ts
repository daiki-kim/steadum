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
        // The dialog is pictured without its slide-in (FIX-22). After the sheet's transform transition Chrome
        // drew its top edge and corners either crisp or blended across two rows (a 2-4 level difference on
        // about 300 pixels), depending on how the sliding layer had last been rastered: under load most runs
        // of the 390px case differed from the baseline. With reduced motion there is no transition, every run
        // draws the same sheet (15 of 15 under load, against 5 of 15 with motion), and the screen it pictures
        // is the same end state (DESIGN.md Motion M7). The motion itself is pinned by ../motion.spec.ts.
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await seedOwner(page, context, locale);
        await page.goto("/meals");
        await expect(page.locator(".ml-meal .ui-list-row").first()).toBeVisible();
        await page.getByRole("button", { name: locale === "en" ? "Add to Breakfast" : "朝食に追加", exact: true }).first().click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        // Settled: no transition on the dialog or its scrim, and nothing animating on the page.
        expect(await dialog.evaluate((element) => [getComputedStyle(element).transitionDuration, getComputedStyle(element, "::backdrop").transitionDuration])).toEqual(["0s", "0s"]);
        await snapshot(page, `dialog-${viewport.name}-${locale}.png`);
      });

      // FOOD-14: the amount step of a table food with its estimated portion taken (「1個 約 100 g」).
      test(`${viewport.width}px: the amount step with an estimated portion`, async ({ page, context }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await seedOwner(page, context, locale);
        await page.goto("/meals");
        await expect(page.locator(".ml-meal .ui-list-row").first()).toBeVisible();
        await page.getByRole("button", { name: locale === "en" ? "Add to Breakfast" : "朝食に追加", exact: true }).first().click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel(locale === "en" ? "Search foods" : "食品を検索").fill(locale === "en" ? "rice ball" : "おにぎり");
        await dialog.getByRole("button", { name: locale === "en" ? "Choose Rice ball, plain" : "おにぎり(具なし)を選ぶ", exact: true }).click();
        const chip = dialog.getByRole("button", { name: locale === "en" ? "1 rice ball about 100 g" : "1個 約 100 g", exact: true });
        await chip.click();
        await expect(chip).toHaveAttribute("aria-pressed", "true");
        await page.locator(":focus").evaluate((element) => (element as HTMLElement).blur());
        await snapshot(page, `dialog-portion-${viewport.name}-${locale}.png`);
      });
    }
  });
}
