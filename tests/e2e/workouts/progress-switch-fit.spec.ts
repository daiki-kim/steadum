import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The exercise progress switches fit every phone width in both locales (FIX-22): at 320px the English
 * period switch cut "30 days" and left "90 days" and "1 year" touching, and the Japanese "トータルボリューム"
 * did not fit half a row. A switch that cannot hold every option whole on one row of equal options wraps
 * into balanced rows (four as two by two, two or three one under the other) instead of shrinking its labels.
 */

const MODES = [
  { exercise: "Barbell Bench Press", metrics: 2 },
  { exercise: "Pull-Up", metrics: 2 },
  { exercise: "Running", metrics: 3 },
] as const;

/**
 * Options per row at each width, per switch. All switches change at one point, where the longest label of
 * either locale stops fitting a row of equal options ("90 days" in a row of four, "トータルボリューム" in a
 * row of two): between 375 and 390px.
 */
const WRAPPED = { period: 2, 2: 1, 3: 1 };
const ONE_ROW = { period: 4, 2: 2, 3: 3 };
const COLUMNS: Record<number, { period: number; 2: number; 3: number }> = {
  320: WRAPPED,
  344: WRAPPED,
  360: WRAPPED,
  375: WRAPPED,
  390: ONE_ROW,
  768: ONE_ROW,
  1024: ONE_ROW,
  1280: ONE_ROW,
};

async function useEnglish(page: Page) {
  const { version } = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const response = await page.request.patch("/api/v1/profile", {
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
    data: { version, locale: "en" },
  });
  expect(response.ok()).toBe(true);
}

async function exerciseId(page: Page, name: string): Promise<string> {
  const catalog = await (await page.request.get("/api/v1/exercises")).json();
  return catalog.items.find((e: { name: string }) => e.name === name).id;
}

/** The options of one switch as laid out: each whole, inside its track and the screen, in rows of equal count. */
async function layout(group: Locator, viewport: number) {
  const track = (await group.boundingBox())!;
  const rows = new Map<number, number>();
  for (const option of await group.getByRole("radio").all()) {
    const name = await option.innerText();
    await expect(option).toBeVisible();
    const box = (await option.boundingBox())!;
    // The label's own box, padding included, inside the option: a label that only just fits its border
    // (no space left to the next option) counts as cut, which scrollWidth alone does not see.
    const room = await option.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return Math.min(text.left - box.left - parseFloat(style.paddingLeft), box.right - parseFloat(style.paddingRight) - text.right);
    });
    expect(room, `${name} is cut`).toBeGreaterThanOrEqual(-0.5);
    expect(box.x, name).toBeGreaterThanOrEqual(track.x);
    expect(box.x + box.width, name).toBeLessThanOrEqual(track.x + track.width);
    expect(box.x + box.width, name).toBeLessThanOrEqual(viewport);
    // One line of text: never taller than a tap target and its track padding.
    expect(box.height, name).toBeLessThanOrEqual(46);
    const top = Math.round(box.y);
    rows.set(top, (rows.get(top) ?? 0) + 1);
  }
  const counts = [...rows.values()];
  return { rows: counts.length, perRow: counts };
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [320, 344, 360, 375, 390, 768, 1024, 1280]) {
    test(`${width}px ${locale}: every period and value option is shown whole, in balanced rows`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(page.context());
      if (locale === "en") await useEnglish(page);
      for (const mode of MODES) {
        await page.goto(`/workouts/exercises/${await exerciseId(page, mode.exercise)}/progress`);
        const period = page.getByRole("radiogroup", { name: locale === "ja" ? "期間" : "Period" });
        const value = page.getByRole("radiogroup", { name: locale === "ja" ? "表示する値" : "Value" });
        await expect(value.getByRole("radio")).toHaveCount(mode.metrics);
        await page.evaluate(() => document.fonts.ready);

        const expected = COLUMNS[width]!;
        const periodColumns = expected.period;
        expect(await layout(period, width), `${mode.exercise} period`).toEqual({ rows: 4 / periodColumns, perRow: Array(4 / periodColumns).fill(periodColumns) });
        const valueColumns = expected[mode.metrics];
        expect(await layout(value, width), `${mode.exercise} value`).toEqual({
          rows: mode.metrics / valueColumns,
          perRow: Array(mode.metrics / valueColumns).fill(valueColumns),
        });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    });
  }
}
