import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { entryRow } from "../meals/support";

/**
 * FOOD-16 (DESIGN-8 3.2, 4): a recipe dish is found with 「料理」 and 「目安」,
 * its page lists what it is made of and says its values are Steadum's
 * estimate, and an entry logged from it shows 「目安」 on the day screen (kept
 * after a reload: the server stores the mark). Against the production build
 * and the seeded dishes (親子丼: 1杯 500 g, 250 g ごはん + 250 g 親子丼の具, FOOD-19).
 */

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

type Locale = "ja" | "en";

const TEXT = {
  ja: {
    add: "朝食に追加",
    dialog: "食品を追加",
    search: "食品を検索",
    query: "おやこどん",
    food: "親子丼",
    select: "親子丼を選ぶ",
    chosen: "選んだ食品",
    chip: "1杯 約 500 g",
    save: "朝食に記録する",
    meal: "朝食",
    dish: "料理",
    estimate: "目安",
    components: "材料",
    rice: "ごはん(精白米)",
    topping: "親子丼の具",
    note: "栄養値は、材料の成分表の値と量から Steadum が計算した目安です。",
    kind: "分類",
  },
  en: {
    add: "Add to Breakfast",
    dialog: "Add food",
    search: "Search foods",
    query: "oyakodon",
    food: "Oyakodon (chicken and egg rice bowl)",
    select: "Choose Oyakodon (chicken and egg rice bowl)",
    chosen: "Chosen food",
    chip: "1 bowl about 500 g",
    save: "Log to Breakfast",
    meal: "Breakfast",
    dish: "Dish",
    estimate: "Estimate",
    components: "Ingredients",
    rice: "Cooked white rice",
    topping: null,
    note: "Steadum's estimate from its ingredients' table values and grams.",
    kind: "Type",
  },
} as const;

async function signInAs(page: Page, context: Parameters<typeof signIn>[0], locale: Locale) {
  await signIn(context);
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(response.status()).toBe(200);
  }
}

async function expectNoOverflow(page: Page, scope: Locator) {
  const overflow = await scope.evaluate((el) => {
    const wide = [el, ...el.querySelectorAll(".ui-list-row, .ui-list-row__meta, .ui-list-row__badges, .fd-chips, .ui-chip, .fd-serving, .fd-component")].filter((node) => node.scrollWidth > node.clientWidth + 1);
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, wide: wide.map((node) => node.className) };
  });
  expect(overflow).toEqual({ page: 0, wide: [] });
}

for (const width of [320, 344, 360, 390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`recipe dishes at ${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("are found with 料理 and 目安, and an entry logged from one shows 目安 on the day screen", async ({ page, context }) => {
        await signInAs(page, context, locale);
        await page.goto("/meals");
        await page.getByRole("button", { name: TEXT[locale].add, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: TEXT[locale].dialog });
        await dialog.getByLabel(TEXT[locale].search).fill(TEXT[locale].query);
        const row = dialog.locator("li.ui-list-row", { has: page.getByRole("button", { name: TEXT[locale].select, exact: true }) });
        const badges = row.locator(".ui-list-row__badges");
        await expect(badges).toHaveText(`${TEXT[locale].dish}${TEXT[locale].estimate}`);
        await expect(badges).toBeVisible();
        // Its portion reads 約, and its per-100 kcal is an estimate at the usual precision (129, not 128.5).
        await expect(row.locator(".ui-list-row__meta")).toHaveText(locale === "ja" ? ["1杯 約 500 g 643 kcal", "100g あたり 129 kcal"] : ["1 bowl about 500 g 643 kcal", "Per 100 g 129 kcal"]);
        await expectNoOverflow(page, dialog);
        if (width === 320 || width === 390 || width === 1280) await dialog.screenshot({ path: `test-results/FOOD-16-search-${locale}-${width}.png` });

        await dialog.getByRole("button", { name: TEXT[locale].select, exact: true }).click();
        const chosen = dialog.getByRole("group", { name: TEXT[locale].chosen });
        await chosen.getByRole("button", { name: TEXT[locale].chip, exact: true }).click();
        await chosen.getByRole("button", { name: TEXT[locale].save, exact: true }).click();
        await expect(dialog).toHaveCount(0);

        const entry = entryRow(page, TEXT[locale].meal, TEXT[locale].food);
        const mark = entry.locator(".ui-list-row__badges");
        await expect(mark).toHaveText(TEXT[locale].estimate);
        await expect(mark).toBeVisible();
        await expectNoOverflow(page, entry);
        await page.reload();
        await expect(entryRow(page, TEXT[locale].meal, TEXT[locale].food).locator(".ui-list-row__badges")).toHaveText(TEXT[locale].estimate);
        if (width === 320 || width === 390 || width === 1280) {
          await entryRow(page, TEXT[locale].meal, TEXT[locale].food).scrollIntoViewIfNeeded();
          await page.screenshot({ path: `test-results/FOOD-16-entry-${locale}-${width}.png` });
        }
      });

      test("a dish's page lists its components with grams and says its values are an estimate", async ({ page, context }) => {
        await signInAs(page, context, locale);
        const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent("親子丼")}`);
        const { items } = (await response.json()) as { items: { id: string; name: string; origin: string }[] };
        const dish = items.find((food) => food.origin === "recipe" && food.name === "親子丼")!;
        await page.goto(`/meals/foods/${dish.id}`);
        await expect(page.getByRole("heading", { level: 1, name: TEXT[locale].food })).toBeVisible();

        const components = page.getByRole("list", { name: TEXT[locale].components });
        await expect(components.getByRole("listitem")).toHaveCount(2);
        await expect(components.getByRole("listitem").nth(0)).toHaveText(`${TEXT[locale].rice}250 g`);
        if (TEXT[locale].topping) await expect(components.getByRole("listitem").nth(1)).toContainText(TEXT[locale].topping!);
        await expect(components.getByRole("listitem").nth(1)).toContainText("250 g");
        // One line per ingredient: the grams sit on the name's line, at the row's right edge.
        const first = components.getByRole("listitem").nth(0);
        const [row, label, grams] = await Promise.all([first.boundingBox(), first.locator(".fd-component__name").boundingBox(), first.locator(".fd-component__grams").boundingBox()]);
        expect(Math.abs(label!.y + label!.height - (grams!.y + grams!.height))).toBeLessThan(2);
        expect(Math.abs(row!.x + row!.width - (grams!.x + grams!.width))).toBeLessThan(1);
        expect(row!.height).toBeLessThan(2 * grams!.height);
        const note = page.getByText(TEXT[locale].note, { exact: true });
        await expect(note).toBeVisible();
        // FOOD-19: a reading width for the list at 1280px (the grams stay near their names), the card's width
        // on a phone, and space between the last ingredient and the 目安 line.
        const heading = page.getByRole("heading", { level: 3, name: TEXT[locale].components, exact: true });
        const [list, noteBox, column] = await Promise.all([components.boundingBox(), note.boundingBox(), heading.boundingBox()]);
        if (width === 1280) expect(list!.width).toBeLessThanOrEqual(28 * 16 + 0.5);
        else expect(Math.abs(list!.width - column!.width)).toBeLessThan(1);
        expect(noteBox!.y - (list!.y + list!.height)).toBeGreaterThanOrEqual(8 - 0.5);
        // An estimate is shown at the usual precision (129 kcal), not to the computed decimals (128.5).
        await expect(page.locator('.fd-nutrients [data-nutrient="calories"] .fd-value')).toHaveText("129 kcal");
        await expect(page.locator('.fd-nutrients [data-nutrient="fatG"] .fd-value')).toHaveText("2.8 g");
        // The kind row names the dish, like its badge.
        const kind = page.locator(".fd-details > div", { has: page.getByText(TEXT[locale].kind, { exact: true }) }).locator("dd");
        await expect(kind).toHaveText(TEXT[locale].dish);
        await expectNoOverflow(page, page.locator("main"));
        if (width === 320 || width === 390 || width === 1280) await page.screenshot({ path: `test-results/FOOD-16-dish-${locale}-${width}.png`, fullPage: true });

        // The page's badges name it a dish and an estimate, as in the search row.
        await expect(page.locator(".ui-badges").first()).toHaveText(`${TEXT[locale].dish}${TEXT[locale].estimate}`);
      });
    });
  }
}
