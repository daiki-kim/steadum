import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled, waitForTodayLoaded } from "./layout";
import { signIn } from "./login";

/**
 * TEST-1: the Today wait the layout tests measure after. Called right after a
 * link to Today is followed (the previous, settled screen is still up and no
 * Today card or loader has mounted yet) and with the day's food read held
 * back, it returns only once every Today card has loaded, in ja and en. The
 * general settle (no loader in `#main`, height steady) alone passes in that
 * gap, on the screen being left.
 */

async function useLocale(page: Page, locale: "ja" | "en") {
  if (locale === "ja") return;
  const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
  const switched = await page.request.patch("/api/v1/profile", {
    data: { version: profile.version, locale },
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
  });
  expect(switched.status()).toBe(200);
}

for (const locale of ["ja", "en"] as const) {
  test(`waitForTodayLoaded (${locale}) returns only after every Today card has loaded, even when called before they mount`, async ({ page, context }) => {
    await signIn(context);
    await useLocale(page, locale);
    await page.goto("/progress");
    await expect(page.locator("#main .ui-layout--dashboard")).toBeVisible();
    await waitForLayoutSettled(page);
    // From here on Today's screen data (the client navigation's fetch) answers 1s late, and the day's food read
    // (Today's nutrition and meals) 1.5s late: the screen being left stays up, settled, in the meantime.
    await page.route(/\/today(?:\?|$)/, async (route) => {
      if (route.request().resourceType() === "fetch") await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.continue();
    });
    let served = false;
    await page.route("**/api/v1/food-days/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      served = true;
      await route.continue();
    });
    await page.locator('a[href="/today"]:visible').first().click();
    await waitForTodayLoaded(page);

    // Read once, without retrying: the wait itself must have covered the late card.
    expect(served).toBe(true);
    expect(await page.locator("#main .ui-loading").count()).toBe(0);
    const nutrition = page.getByRole("region", { name: locale === "ja" ? "今日の栄養" : "Today's nutrition", exact: true });
    expect(await nutrition.isVisible()).toBe(true);
    for (const testId of ["today-workout", "today-meals", "today-body", "body-goal-panel"]) {
      expect(await page.getByTestId(testId).isVisible(), testId).toBe(true);
    }
  });
}
