import { expect, test } from "../fixtures";
import { seedOwner, type Locale } from "../visual/seed";

/**
 * DESIGN-4 (design review): the live session's set rows fit every phone width in both locales. The set head
 * (number, warm-up chip, move and delete) needs about 313px in Japanese, more than a 390px phone gives it, and
 * widened the page; it now wraps its tools under the number and chip wherever they do not fit.
 */

for (const locale of ["ja", "en"] as Locale[]) {
  for (const width of [320, 344, 360, 375, 390]) {
    test(`${width}px ${locale}: a session with a warm-up set has no horizontal scroll, and every set head stays inside its row`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      const { sessionId } = await seedOwner(page, context, locale);
      await page.goto(`/workouts/sessions/${sessionId}`);
      await expect(page.getByRole("article")).toHaveCount(2);
      const warmup = page.locator(".wk-set .ui-chip[aria-pressed='true']");
      await expect(warmup).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready);

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const overflow = await page.locator(".wk-set").evaluateAll((rows) =>
        rows.flatMap((row) => {
          const box = row.getBoundingClientRect();
          return [...row.querySelectorAll(".wk-set__head > *, .wk-set__tools > *")]
            .map((part) => part.getBoundingClientRect())
            .filter((part) => part.right > box.right + 0.5 || part.left < box.left - 0.5)
            .map((part) => `${Math.round(part.left)}–${Math.round(part.right)} outside ${Math.round(box.left)}–${Math.round(box.right)}`);
        }),
      );
      expect(overflow).toEqual([]);
      // The tools stay whole tap targets.
      for (const tool of await page.locator(".wk-set__tools button").all()) expect((await tool.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    });
  }
}
