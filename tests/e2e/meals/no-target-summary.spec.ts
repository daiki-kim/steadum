import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { logFood, ownerToday } from "./support";

/**
 * FIX-33: a day without nutrition targets says so once. On Today and Meals the
 * summary shows the "no target" empty state and the four totals (calories and
 * PFC) as intake figures, without a 「目標未設定」 / "No target" line on each
 * tile (the "says it twice" pattern FIX-27 removed from the meals card).
 */

type Locale = "ja" | "en";

const COPY: Record<Locale, { today: string; meals: string; empty: string; perTile: string; calories: string }> = {
  ja: { today: "今日の栄養", meals: "1日の合計", empty: "この日の栄養目標はありません", perTile: "目標未設定", calories: "234 kcal" },
  en: { today: "Today's nutrition", meals: "Daily total", empty: "No nutrition target for this day", perTile: "No target", calories: "234 kcal" },
};

async function useLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const response = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() }, data: { version: 1, locale } });
  expect(response.ok()).toBe(true);
}

for (const width of [390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test(`no targets: the summary says it once and keeps the four intake figures, on Today and Meals (${width}px ${locale})`, async ({ page, context }) => {
      const copy = COPY[locale];
      await page.setViewportSize({ width, height: 900 });
      await signIn(context);
      await useLocale(page, locale);
      // 150 g of rice: every total has a figure, so a tile is never empty for another reason.
      await logFood(page, { name: "ごはん(精白米)", localDate: await ownerToday(page), meal: "lunch", quantity: 150 });

      for (const [path, name] of [["/today", copy.today], ["/meals", copy.meals]] as const) {
        await page.goto(path);
        const region = page.getByRole("region", { name, exact: true });
        // Wait for the day's figures before the absence checks.
        await expect(region.locator('[data-nutrient="calories"] .ml-macro__value')).toHaveText(copy.calories);
        await expect(region.getByRole("heading", { name: copy.empty })).toBeVisible();
        await expect(region.getByText(copy.empty)).toHaveCount(1);
        await expect(region.getByText(copy.perTile, { exact: true })).toHaveCount(0);
        const tiles = region.locator(".ml-macro");
        await expect(tiles).toHaveCount(4);
        for (const tile of await tiles.all()) {
          await expect(tile.locator(".ml-macro__label")).toBeVisible();
          await expect(tile.locator(".ml-macro__value")).toBeVisible();
          await expect(tile.locator(".ml-macro__value")).toHaveText(/\d/);
          await expect(tile.locator(".ml-macro__target, .ml-bar")).toHaveCount(0);
          // No tile overflows its box at either width.
          expect(await tile.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        // The way to set one stays, once.
        await expect(region.getByRole("link", { name: locale === "ja" ? "目標を設定する" : "Set targets" })).toHaveCount(1);
      }
    });
  }
}
