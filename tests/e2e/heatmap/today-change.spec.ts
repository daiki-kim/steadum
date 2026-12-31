import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { entryRow, headers, logFood, meal, ownerToday } from "../meals/support";
import { signIn } from "../support/login";

/**
 * GAP-19 (spec 11.1-5, M6): on the real screens, today's square fades to its new level when the user's own save
 * in this tab changed it, whether they stay on the screen (Today: a menu added to a meal) or come back to it
 * (Progress → the meals day → a food added → back); a re-fetch with no save of theirs behind it (another device)
 * switches the shade with no transition, and under reduced motion nothing runs. Transitions are read from the
 * browser's own `transitionrun` events on today's squares, recorded from before the change.
 */

const mobile = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };

const todayMark = (page: Page, kind: "workouts" | "meals") => page.getByTestId(`heatmap-${kind}`).locator(".ui-grid__mark[data-today]");

/** Records every transition that starts on a today square, as "<kind>:<property>", for this document's life (client navigation included). */
async function recordTodayTransitions(page: Page) {
  await page.evaluate(() => {
    const runs: string[] = [];
    (window as unknown as { todayRuns: string[] }).todayRuns = runs;
    document.addEventListener(
      "transitionrun",
      (event) => {
        const target = event.target as Element;
        if (target.matches(".ui-grid__mark[data-today]")) runs.push(`${target.closest("[data-kind]")?.getAttribute("data-kind")}:${event.propertyName}`);
      },
      true,
    );
  });
}

const todayRuns = (page: Page) => page.evaluate(() => (window as unknown as { todayRuns: string[] }).todayRuns);

async function menuOfRice(page: Page) {
  const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
  const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
  const response = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name: "朝の定番", items: [{ foodId: rice.id, quantity: 150 }] } });
  expect(response.status()).toBe(201);
}

/** Today's 「メニューから追加」 to dinner: the user's own save, on this screen. */
async function addMenuOnToday(page: Page) {
  await page.getByTestId("today-meals").getByRole("button", { name: "メニューから追加" }).click();
  const dialog = page.getByRole("dialog", { name: "メニューから追加" });
  await dialog.getByRole("button", { name: "「朝の定番」を選ぶ" }).click();
  await dialog.getByRole("radio", { name: "夕食" }).click();
  await dialog.getByRole("button", { name: "夕食に追加" }).click();
  await expect(dialog).toHaveCount(0);
}

test.describe("today's square follows the user's own record (GAP-19)", () => {
  for (const viewport of [mobile, desktop]) {
    test(`${viewport.width}px: on Today, a menu the user adds fades today's meals square to its new level; the workout square stays`, async ({ page, context }) => {
      await page.setViewportSize(viewport);
      await signIn(context);
      await menuOfRice(page);
      await page.goto("/today");
      await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "0");
      await expect(todayMark(page, "meals")).not.toHaveAttribute("data-changed");
      await recordTodayTransitions(page);

      await addMenuOnToday(page);
      await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "1");
      await expect(todayMark(page, "meals")).toHaveAttribute("data-changed", "");
      await expect.poll(() => todayRuns(page)).toEqual(["meals:background-color"]);
      await expect(todayMark(page, "workouts")).not.toHaveAttribute("data-changed");
    });
  }

  test("on Progress, a food the user adds on the meals day fades today's square when they come back", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    await page.goto("/progress");
    await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "0");
    await recordTodayTransitions(page);

    // Today's meals square opens the day (client navigation: the maps' read is kept for the way back).
    await page.getByTestId("heatmap-meals").locator(`a[data-date="${today}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/meals/${today}$`));
    await meal(page, "朝食").getByRole("button", { name: "朝食に追加" }).click();
    const dialog = page.getByRole("dialog", { name: "食品を追加" });
    await dialog.getByLabel("食品を検索").fill("ごはん");
    await dialog.getByRole("button", { name: "ごはん(精白米)を選ぶ" }).click();
    await dialog.getByLabel("摂取量").fill("100");
    await dialog.getByLabel("摂取量").press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(entryRow(page, "朝食", "ごはん(精白米)")).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/progress$/);
    await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "1");
    await expect(todayMark(page, "meals")).toHaveAttribute("data-changed", "");
    await expect.poll(() => todayRuns(page)).toEqual(["meals:background-color"]);
  });

  test("a level change from a re-fetch with no save of the user's (another device) switches at once, with no transition", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    await page.goto("/progress");
    await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "0");
    await recordTodayTransitions(page);

    // Another device records today's breakfast; this tab saves nothing.
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "breakfast", quantity: 100 });
    await page.getByTestId("heatmap-meals").locator(`a[data-date="${today}"]`).click();
    await expect(entryRow(page, "朝食", "ごはん(精白米)")).toBeVisible();
    await page.goBack();
    // The kept read (level 0) is shown first, then the re-fetch brings level 1.
    await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "1");
    await expect(todayMark(page, "meals")).not.toHaveAttribute("data-changed");
    expect(await todayMark(page, "meals").evaluate((mark) => getComputedStyle(mark).transitionDuration)).toBe("0s");
    // Long enough for a 180ms transition to have started.
    await page.waitForTimeout(400);
    expect(await todayRuns(page)).toEqual([]);
  });
});

test.describe("today's square under reduced motion (GAP-19, M7)", () => {
  test.use({ reducedMotion: "reduce" });

  test("the user's own save switches the shade at once: no marker, no transition", async ({ page, context }) => {
    await signIn(context);
    await menuOfRice(page);
    await page.goto("/today");
    await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "0");
    await recordTodayTransitions(page);

    await addMenuOnToday(page);
    await expect(todayMark(page, "meals")).toHaveAttribute("data-level", "1");
    await expect(todayMark(page, "meals")).not.toHaveAttribute("data-changed");
    expect(await todayMark(page, "meals").evaluate((mark) => getComputedStyle(mark).transitionDuration)).toBe("0s");
    await page.waitForTimeout(400);
    expect(await todayRuns(page)).toEqual([]);
  });
});
