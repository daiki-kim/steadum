import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The Meals area's own navigation (UX-10): the same form as the Workouts one (UX-1) — Log, Foods,
 * Menus and Targets as button-shaped links in one row above the heading, at the same place with
 * the same look on every Meals screen, the current one marked with aria-current and drawn in the
 * meal accent (sky blue) where Workouts draws it in green.
 */

type Locale = "ja" | "en";

const LABELS: Record<Locale, { nav: string; items: [string, string, string, string]; workouts: string }> = {
  ja: { nav: "食事のセクション", items: ["記録", "食品", "メニュー", "目標"], workouts: "ワークアウトのメニュー" },
  en: { nav: "Meal sections", items: ["Log", "Foods", "Menus", "Targets"], workouts: "Workout sections" },
};
const HREFS = ["/meals", "/meals/foods", "/meals/menus", "/meals/targets"];
const BLUE = "rgb(122, 179, 224)"; // --color-meal (#7ab3e0)
const GREEN = "rgb(95, 184, 141)"; // --color-workout (#5fb88d)

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });
const areaNav = (page: Page, locale: Locale) => page.getByRole("navigation", { name: LABELS[locale].nav });

async function useEnglish(page: Page) {
  const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
  expect(response.ok(), await response.text()).toBe(true);
}

/** A food and a menu of the signed-in user, for their detail screens. */
async function seedDetails(page: Page): Promise<{ food: string; menu: string }> {
  const foods = (await (await page.request.get("/api/v1/foods")).json()) as { items: { id: string }[] };
  const food = foods.items[0]!.id;
  const menu = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name: "UX-10", items: [{ foodId: food, quantity: 100 }] } });
  expect(menu.status(), await menu.text()).toBe(201);
  return { food, menu: ((await menu.json()) as { id: string }).id };
}

/** The area nav on `path`: its four links in order, the `current` one marked, above the heading and outside the cards. */
async function expectNav(page: Page, locale: Locale, path: string, current: number, kind: "page" | "true") {
  await page.goto(path);
  const nav = areaNav(page, locale);
  await expect(nav).toBeVisible();
  const links = nav.getByRole("link");
  await expect(links).toHaveText(LABELS[locale].items);
  for (const [index, href] of HREFS.entries()) {
    const link = links.nth(index);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAccessibleName(LABELS[locale].items[index]!);
    if (index === current) await expect(link).toHaveAttribute("aria-current", kind);
    else await expect(link).not.toHaveAttribute("aria-current");
  }
  // Measured once the screen has loaded, so the heading is the screen's own, not a loading state's.
  await expect(page.locator("#main .ui-loading")).toHaveCount(0);
  const heading = page.getByRole("heading", { level: 1 }).first();
  await expect(heading).toBeVisible();
  expect((await nav.boundingBox())!.y).toBeLessThan((await heading.boundingBox())!.y);
  await expect(page.locator(".ui-card").locator("nav")).toHaveCount(0);
  return nav;
}

async function expectFits(page: Page, nav: Locator) {
  for (const link of await nav.getByRole("link").all()) {
    const box = await link.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, height: el.getBoundingClientRect().height }));
    expect(box.scroll, `${await link.textContent()} fits its button`).toBeLessThanOrEqual(box.client);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  const own = await nav.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(own.scroll).toBeLessThanOrEqual(own.client);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const width of [390, 1024, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("every Meals screen shows the area nav at the same place, marking where it is", async ({ page, context }) => {
        await signIn(context);
        if (locale === "en") await useEnglish(page);
        const { food, menu } = await seedDetails(page);
        const screens: Array<[string, number, "page" | "true"]> = [
          ["/meals", 0, "page"],
          ["/meals/2026-01-05", 0, "true"],
          ["/meals/foods", 1, "page"],
          ["/meals/foods/new", 1, "true"],
          [`/meals/foods/${food}`, 1, "true"],
          ["/meals/menus", 2, "page"],
          ["/meals/menus/new", 2, "true"],
          [`/meals/menus/${menu}`, 2, "true"],
          ["/meals/targets", 3, "page"],
        ];
        let first: { x: number; y: number; width: number; height: number } | null = null;
        for (const [path, current, kind] of screens) {
          const nav = await expectNav(page, locale, path, current, kind);
          await expectFits(page, nav);
          const box = (await nav.boundingBox())!;
          first ??= box;
          expect(box, `the nav on ${path} sits where it does on /meals`).toEqual(first);
        }

        // The same place and height as the Workouts nav: one form for both areas (from 1024px the
        // width follows the labels; below it both span the column).
        await page.goto("/workouts");
        const workouts = page.getByRole("navigation", { name: LABELS[locale].workouts });
        await expect(workouts).toBeVisible();
        const other = (await workouts.boundingBox())!;
        expect({ x: other.x, y: other.y, height: other.height }).toEqual({ x: first!.x, y: first!.y, height: first!.height });
        if (width < 1024) expect(other.width).toBe(first!.width);
      });
    });
  }
}

test.describe("meal area nav", () => {
  test("moves between the screens; the screens hold no other links to the sections or back to Meals", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await expect(page.getByRole("heading", { level: 1, name: "食事" })).toBeVisible();
    // Once the day has loaded (its summary keeps its own 「目標を設定する」 link), the old ghost links of the
    // header are gone: the header holds no link, and no link outside the nav names a section screen.
    await expect(page.getByRole("region", { name: "1日の合計" })).toBeVisible();
    await expect(page.locator("#main .ui-loading")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "目標を設定する" })).toBeVisible();
    await expect(page.locator(".ml-header a")).toHaveCount(0);
    for (const name of ["食品カタログ", "カスタムメニュー", "栄養目標"]) {
      await expect(page.locator("#main a:not(.ui-area-nav__link)").filter({ hasText: name })).toHaveCount(0);
    }

    const nav = areaNav(page, "ja");
    const steps: Array<[string, string, string]> = [
      ["食品", "/meals/foods", "食品カタログ"],
      ["メニュー", "/meals/menus", "カスタムメニュー"],
      ["目標", "/meals/targets", "栄養目標"],
      ["記録", "/meals", "食事"],
    ];
    for (const [label, url, heading] of steps) {
      await nav.getByRole("link", { name: label, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      await expect(nav.getByRole("link", { name: label, exact: true })).toHaveAttribute("aria-current", "page");
      // 「食事へ戻る」 on the three section screens was the nav's 「記録」 again (decisions UX-10).
      if (url !== "/meals") await expect(page.getByRole("link", { name: "食事へ戻る" })).toHaveCount(0);
    }
  });

  test("draws the current item in the meal accent, the Workouts one in green", async ({ page, context }) => {
    await signIn(context);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/meals/foods");
    const current = areaNav(page, "ja").getByRole("link", { name: "食品" });
    await expect(current).toBeVisible();
    const meal = await current.evaluate((el) => ({ color: getComputedStyle(el).color, shadow: getComputedStyle(el).boxShadow }));
    expect(meal.color).toBe(BLUE);
    expect(meal.shadow).toContain(BLUE);
    const other = await areaNav(page, "ja").getByRole("link", { name: "記録" }).evaluate((el) => getComputedStyle(el).color);
    expect(other).not.toBe(BLUE);

    await page.goto("/workouts/history");
    const workout = page.getByRole("navigation", { name: "ワークアウトのメニュー" }).getByRole("link", { name: "履歴" });
    await expect(workout).toBeVisible();
    const green = await workout.evaluate((el) => ({ color: getComputedStyle(el).color, shadow: getComputedStyle(el).boxShadow }));
    expect(green.color).toBe(GREEN);
    expect(green.shadow).toContain(GREEN);
  });

  for (const locale of ["ja", "en"] as const) {
    test(`shows a focus ring on Tab (${locale})`, async ({ page, context }) => {
      await signIn(context);
      if (locale === "en") await useEnglish(page);
      await page.goto("/meals/menus");
      const link = areaNav(page, locale).getByRole("link", { name: LABELS[locale].items[2], exact: true });
      await expect(link).toBeVisible();
      await link.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
      const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle + " " + getComputedStyle(el).outlineWidth);
      expect(outline).toBe("solid 2px");
    });
  }
});
