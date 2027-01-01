import { randomUUID } from "node:crypto";

import type { BrowserContext, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * FOOD-15 (DESIGN-8 3.7): menu totals add up their foods' values, so the menu screens cite the MEXT tables
 * iff one of the foods behind the totals on screen rests on them: the menu list, a menu's page (its form
 * totals) and both steps of "Add from a menu". A menu of own foods cites nothing.
 */

type Locale = "ja" | "en";

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

const COPY = {
  ja: {
    rice: "ごはん(精白米)",
    source: "出典: 日本食品標準成分表(八訂)増補2023年",
    open: "メニューから追加",
    select: (name: string) => `「${name}」を選ぶ`,
    list: "メニュー一覧",
    totals: "合計",
  },
  en: {
    rice: "Cooked white rice",
    source: "Source: Standard Tables of Food Composition in Japan (8th rev., 2023 suppl.), MEXT",
    open: "Add from a menu",
    select: (name: string) => `Choose “${name}”`,
    list: "Menus",
    totals: "Totals",
  },
} as const;

async function setUp(page: Page, context: BrowserContext, locale: Locale) {
  await signIn(context);
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(response.status()).toBe(200);
  }
}

async function riceId(page: Page): Promise<string> {
  const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん(精白米)")}`);
  const { items } = (await response.json()) as { items: { id: string; name: string; common: boolean }[] };
  return items.find((food) => food.common && food.name === "ごはん(精白米)")!.id;
}

async function ownFoodId(page: Page): Promise<string> {
  const response = await page.request.post("/api/v1/foods", {
    headers: headers(),
    data: { name: `自家製グラノーラ-${randomUUID().slice(0, 6)}`, baseUnit: "g", calories: 450, proteinG: 10, fatG: 18, carbG: 62 },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function createMenu(page: Page, name: string, foodIds: string[]): Promise<string> {
  const response = await page.request.post("/api/v1/custom-menus", {
    headers: headers(),
    data: { name, items: foodIds.map((foodId) => ({ foodId, quantity: 100 })) },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

for (const width of [390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    const copy = COPY[locale];

    test.describe(`menu citations at ${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("a menu with a table food cites the tables in the list, on its page and in both steps of the adder", async ({ page, context }) => {
        await setUp(page, context, locale);
        const own = await ownFoodId(page);
        const mixed = await createMenu(page, "朝定食", [await riceId(page), own]);
        await createMenu(page, "自作だけ", [own]);

        await page.goto("/meals/menus");
        const main = page.locator("main");
        await expect(main.getByRole("list", { name: copy.list })).toBeVisible();
        const listSource = main.locator(".fd-source");
        await expect(listSource).toHaveText([copy.source]);
        await expect(listSource).toBeVisible();
        expect(await listSource.evaluate((el) => el.closest(".ui-list"))).toBeNull();

        await main.getByRole("button", { name: copy.open, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: copy.open });
        await expect(dialog.getByRole("button", { name: copy.select("朝定食") })).toBeVisible();
        await expect(dialog.locator(".fd-source")).toHaveText([copy.source]);
        await dialog.getByRole("button", { name: copy.select("朝定食") }).click();
        const totals = dialog.locator(".mn-amounts__totals");
        await expect(totals.getByRole("definition").first()).toBeVisible();
        await expect(totals.locator(".fd-source")).toHaveText([copy.source]);
        await expect(totals.locator(".fd-source")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();

        await page.goto(`/meals/menus/${mixed}`);
        const formTotals = page.locator("main .mn-amounts__totals");
        await expect(formTotals.getByRole("definition").first()).toBeVisible();
        await expect(formTotals.locator(".fd-source")).toHaveText([copy.source]);
        await expect(formTotals.locator(".fd-source")).toBeVisible();
      });

      test("a menu of own foods cites nothing, in the list, on its page or in the adder", async ({ page, context }) => {
        await setUp(page, context, locale);
        const onlyOwn = await createMenu(page, "自作だけ", [await ownFoodId(page)]);

        await page.goto("/meals/menus");
        const main = page.locator("main");
        await expect(main.getByRole("list", { name: copy.list }).getByText("自作だけ")).toBeVisible();
        await expect(main.locator(".fd-source")).toHaveCount(0);

        await main.getByRole("button", { name: copy.open, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: copy.open });
        await dialog.getByRole("button", { name: copy.select("自作だけ") }).click();
        await expect(dialog.locator(".mn-amounts__totals").getByRole("definition").first()).toBeVisible();
        await expect(dialog.locator(".fd-source")).toHaveCount(0);
        await page.keyboard.press("Escape");

        await page.goto(`/meals/menus/${onlyOwn}`);
        const formTotals = page.locator("main .mn-amounts__totals");
        await expect(formTotals.getByRole("definition").first()).toBeVisible();
        await expect(formTotals.locator(".fd-source")).toHaveCount(0);
      });
    });
  }
}
