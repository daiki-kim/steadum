import { expect, test } from "../fixtures";
import { ownerToday } from "../meals/support";
import {
  activeSession,
  addMenuFromToday,
  addRice,
  completeSession,
  entryRows,
  mark,
  menuOfRice,
  recordWeight,
  sessionRow,
  signedIn,
  type Locale,
} from "../support/first-record";

/**
 * Baselines of the first-record mark (MOTION-3, Moments E4) at 390px and 1280px, in Japanese and English: under the
 * completed session's row, under a meal entry's row, under Today's meal slot and under the body form. Each image is
 * the part that holds the mark, at rest (reduced motion: the line drawn, the phrase shown). What changes from run to
 * run (a session's times, the body form's date) is masked. Run
 * `npx playwright test tests/e2e/visual --update-snapshots` after an intended change and look at every png.
 */

test.skip(process.platform !== "darwin", "visual baselines are made and compared on macOS only (decisions B-062)");
test.use({ timezoneId: "Asia/Tokyo" });

const MAX_DIFF_PIXELS = 100;
const PIXEL_THRESHOLD = 0.01;
const WIDTHS = [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 800 },
] as const;
const LOCALES: Locale[] = ["ja", "en"];
const shot = { maxDiffPixels: MAX_DIFF_PIXELS, threshold: PIXEL_THRESHOLD };

for (const size of WIDTHS) {
  for (const locale of LOCALES) {
    test.describe(`first-record ${size.name} ${size.width}px ${locale}`, () => {
      test.use({ viewport: { width: size.width, height: size.height } });

      test.beforeEach(async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
      });

      test("session row", async ({ page }) => {
        const me = await signedIn(page, locale);
        await completeSession(page, locale, await activeSession(me.userId, "Push"));
        const list = page.locator("#main .wk-day__list");
        await expect(mark(sessionRow(page, "Push"))).toBeVisible();
        // The completion's toast would cover the list: it is closed first (the mark stays).
        await page.locator(".ui-toast .ui-icon-button").click();
        await expect(page.locator(".ui-toast")).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expect(list).toHaveScreenshot(`first-record-session-${size.name}-${locale}.png`, { ...shot, mask: [list.locator(".ui-list-row__meta")] });
      });

      test("meal row", async ({ page }) => {
        await signedIn(page, locale);
        await page.goto(`/meals/${await ownerToday(page)}`);
        await addRice(page, locale);
        await expect(mark(entryRows(page, locale).first())).toBeVisible();
        await page.mouse.move(0, 0);
        await expect(page.locator('#main .ml-meal[data-meal="breakfast"]')).toHaveScreenshot(`first-record-meal-${size.name}-${locale}.png`, shot);
      });

      test("today meal slot", async ({ page }) => {
        await signedIn(page, locale);
        await menuOfRice(page, "M3 dinner");
        await page.goto("/today");
        await addMenuFromToday(page, locale, "M3 dinner");
        const meals = page.getByTestId("today-meals");
        await expect(mark(meals)).toBeVisible();
        await page.mouse.move(0, 0);
        await expect(meals).toHaveScreenshot(`first-record-today-${size.name}-${locale}.png`, shot);
      });

      test("body form", async ({ page }) => {
        await signedIn(page, locale);
        await page.goto("/progress/body");
        await recordWeight(page, locale, "70.5");
        const form = page.getByTestId("body-record-form");
        await expect(mark(form)).toBeVisible();
        await page.mouse.move(0, 0);
        await expect(page.locator("#main .body-screen__entry")).toHaveScreenshot(`first-record-body-${size.name}-${locale}.png`, { ...shot, mask: [form.locator('input[type="date"]')] });
      });
    });
  }
}
