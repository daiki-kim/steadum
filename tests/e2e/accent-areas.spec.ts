import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { waitForTodayLoaded } from "./support/layout";
import { signIn } from "./support/login";

/**
 * UX-8 (PO 2026-11-29): workouts are green, meals sky blue. The parts that mark
 * an area — the filled button, the current navigation item, the progress bars,
 * the contribution map — take the workout accent (primary #5fb88d) in the workout
 * area and the meal accent (secondary #7ab3e0) in the meal area, on the meal
 * screens and on the meal parts of the Today and Progress screens.
 */

const GREEN = "rgb(95, 184, 141)"; // --color-primary #5fb88d
const BLUE = "rgb(122, 179, 224)"; // --color-secondary #7ab3e0
const ON_BLUE = "rgb(11, 26, 40)"; // --color-on-secondary #0b1a28

const mainNav = (page: Page) => page.getByRole("navigation", { name: "メインナビゲーション" });

async function style(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.color, background: s.backgroundColor, shadow: s.boxShadow };
  });
}

/** The area accent a region resolves to (the custom property, substituted). */
const accentOf = (locator: Locator) => locator.evaluate((el) => getComputedStyle(el).getPropertyValue("--color-accent").trim());

test.beforeEach(async ({ context }) => {
  await signIn(context);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
]) {
  test(`meal screens fill the primary button and mark the current item in sky blue, workouts in green (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/meals");
    const addFood = page.locator(".ui-button--primary:visible").filter({ hasText: "食品を追加" }).first();
    expect(await style(addFood)).toMatchObject({ background: BLUE, color: ON_BLUE });
    const currentMeal = mainNav(page).locator('a[aria-current="page"]');
    await expect(currentMeal).toHaveText("食事");
    const meal = await style(currentMeal);
    expect(meal.color).toBe(BLUE);
    if (viewport.name === "desktop") expect(meal.shadow).toContain(BLUE);

    for (const path of ["/meals/foods", "/meals/menus", "/meals/targets"]) {
      await page.goto(path);
      await expect(mainNav(page).locator('a[aria-current="page"]')).toHaveText("食事");
      expect(await accentOf(page.locator("main h1"))).toBe("#7ab3e0");
    }

    await page.goto("/workouts");
    const currentWorkout = mainNav(page).locator('a[aria-current="page"]');
    await expect(currentWorkout).toHaveText("ワークアウト");
    expect((await style(currentWorkout)).color).toBe(GREEN);
    expect(await accentOf(page.locator("main h1"))).toBe("#5fb88d");
  });
}

test("the Today screen draws the nutrition and meal cards in sky blue, the workout card in green", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // One logged meal today, so the meals card marks breakfast as logged.
  const today = (await (await page.request.get("/api/v1/contributions")).json()).today as string;
  const foods = await (await page.request.get("/api/v1/foods")).json();
  const logged = await page.request.post("/api/v1/food-entries", {
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
    data: { foodId: foods.items[0].id, localDate: today, meal: "breakfast", quantity: 100 },
  });
  expect(logged.ok()).toBe(true);
  await page.goto("/today");
  await waitForTodayLoaded(page);
  expect(await accentOf(page.locator(".td-nutrition"))).toBe("#7ab3e0");
  expect(await accentOf(page.getByTestId("today-meals"))).toBe("#7ab3e0");
  expect(await accentOf(page.getByTestId("today-workout"))).toBe("#5fb88d");
  // The two actions: workout in green, meal in sky blue (STYLE-2, the start of the rule).
  expect((await style(page.locator(".td-actions__workout"))).color).toBe(GREEN);
  expect((await style(page.locator(".td-actions__meal"))).color).toBe(BLUE);
  // A logged meal is marked in the meal accent.
  const breakfast = page.locator('.td-meal-status__item[data-meal="breakfast"][data-logged="true"] .td-meal-status__value');
  expect((await style(breakfast)).color).toBe(BLUE);
});

test("the 継続マップ shades workouts in green and meals in sky blue, and the nutrition trend is sky blue", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/progress");
  const tone = (kind: string) => page.getByTestId(`heatmap-${kind}`).evaluate((el) => getComputedStyle(el).getPropertyValue("--hm-tone").trim());
  expect(await tone("workouts")).toBe("#5fb88d");
  expect(await tone("meals")).toBe("#7ab3e0");
  // The legend's strongest-but-one square is the tone itself.
  const legendMark = (kind: string) => page.getByTestId(`heatmap-${kind}`).locator('.ui-grid__mark[data-level="3"]').first();
  expect(await legendMark("workouts").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(GREEN);
  expect(await legendMark("meals").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(BLUE);
  expect(await accentOf(page.getByTestId("nutrition-trend"))).toBe("#7ab3e0");
});

/**
 * UX-9 (PO 2026-11-29): secondary actions are neutral in both areas. Outlined buttons carry the body
 * text colour on a faint grey line, text links are the body text underlined, and the focus ring is a
 * neutral near the body text — never green or sky blue.
 */
const TEXT = "rgb(249, 249, 253)"; // --color-text #f9f9fd

async function ring(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate((el) => {
    (el as HTMLElement).focus({ focusVisible: true } as FocusOptions);
    const s = getComputedStyle(el);
    return { matches: el.matches(":focus-visible"), outline: `${s.outlineStyle} ${s.outlineColor}` };
  });
}

test("outlined buttons, links and the focus ring are neutral in the meal and the workout areas (UX-9)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/meals");
  const menuAdd = page.locator(".ml-add-bar__menu:visible").first();
  const meal = await style(menuAdd);
  expect(meal.color).toBe(TEXT);
  expect(meal.shadow).not.toContain(BLUE);
  expect(meal.shadow).not.toContain(GREEN);
  expect(await ring(menuAdd)).toEqual({ matches: true, outline: `solid ${TEXT}` });

  await page.goto("/workouts/exercises");
  const filters = page.locator(".ex-filters__toggle");
  const workout = await style(filters);
  expect(workout.color).toBe(TEXT);
  expect(workout.shadow).not.toContain(GREEN);
  expect(await ring(filters)).toEqual({ matches: true, outline: `solid ${TEXT}` });

  await page.goto("/progress/body");
  const back = page.locator(".ui-back-link__text");
  const link = await back.evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.color, line: s.textDecorationLine };
  });
  await expect(back).toBeVisible();
  expect(link).toEqual({ color: TEXT, line: "underline" });
});
