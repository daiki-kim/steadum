import type { Locator, Page } from "@playwright/test";

import { expect } from "../fixtures";

/**
 * Waits until the Today screen (in Japanese) has finished its first load: every card and
 * section is on the page, no `Loading` placeholder is left in `#main` (the
 * cards, the nutrition totals, the goal panel and the maps each load their own
 * data), and the page height has settled.
 *
 * Measuring the page's bottom before this (FIX-3) scrolls a page that is still
 * loading; the cards then grow under the scroll position and the measurement
 * is of a page the user never sees.
 */
export async function waitForTodayLoaded(page: Page) {
  for (const card of [
    page.getByTestId("today-workout"),
    page.getByRole("region", { name: "今日の栄養" }),
    page.getByTestId("today-meals"),
    page.getByTestId("today-body"),
    page.getByTestId("body-goal-panel"),
    page.locator(".td-maps"),
  ]) {
    await expect(card).toBeVisible();
  }
  await waitForLayoutSettled(page);
}

/**
 * No `Loading` placeholder in `#main`, web fonts loaded, and the document
 * height unchanged across several consecutive animation frames.
 */
export async function waitForLayoutSettled(page: Page) {
  await expect(page.locator("#main .ui-loading")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        await document.fonts.ready;
        const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const before = document.documentElement.scrollHeight;
        for (let i = 0; i < 5; i++) await frame();
        return document.documentElement.scrollHeight === before;
      }),
    )
    .toBe(true);
}

/** Scrolls to the very bottom and waits until the viewport has got there. */
export async function scrollToBottom(page: Page) {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect
    .poll(() => page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight))
    .toBe(true);
}

/**
 * The element's box once it has stopped moving: the same in two reads several
 * animation frames apart (FIX-6). A box read while the page still lays out (a
 * scroll that has not landed, a card that is still growing) is not where the
 * user sees the element.
 */
export async function settledBox(locator: Locator) {
  let last = "";
  let box: { x: number; y: number; width: number; height: number } | null = null;
  await expect
    .poll(async () => {
      await locator.page().evaluate(async () => {
        const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        for (let i = 0; i < 3; i++) await frame();
      });
      box = await locator.boundingBox();
      const now = JSON.stringify(box);
      const same = box !== null && now === last;
      last = now;
      return same;
    })
    .toBe(true);
  return box!;
}
