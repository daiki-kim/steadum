import type { Locator, Page } from "@playwright/test";

import { expect } from "../fixtures";

/**
 * Waits until the Today screen (ja or en) has finished its first load: every card and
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
    // Rendered only once the day's food read is in (a loader stands in for it until then).
    page.getByRole("region", { name: /^(?:今日の栄養|Today's nutrition)$/ }),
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
 * No `Loading` placeholder in `#main` at the start and at the end of a run of
 * consecutive animation frames, web fonts loaded, and the document height
 * unchanged across those frames.
 *
 * It cannot tell a loader that has not mounted yet from one that is gone: called
 * right after a navigation it may pass before the screen has rendered anything.
 * Callers first wait for the screen's data-driven content (the element they
 * measure, or `waitForTodayLoaded` on Today), then call this (TEST-1).
 */
export async function waitForLayoutSettled(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          await document.fonts.ready;
          const loading = () => document.querySelector("#main .ui-loading") !== null;
          if (loading()) return "loading";
          const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const before = document.documentElement.scrollHeight;
          for (let i = 0; i < 5; i++) await frame();
          if (loading()) return "loading";
          return document.documentElement.scrollHeight === before ? "settled" : "moving";
        }),
      { message: "no loader in #main and the page height steady" },
    )
    .toBe("settled");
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
