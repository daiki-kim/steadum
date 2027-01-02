import { randomUUID } from "node:crypto";

import type { BrowserContext, Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * FOOD-15 (DESIGN-8 3.4, 3.7): provenance on screen, against the production build and the seeded MEXT tables.
 * 「算出」 sits under the derived 糖質 of a table food and under no other value; the tables' citation shows
 * iff a table value is shown (a table food's page with what Steadum added, a day whose entries rest on the
 * tables), typical values say so, own values say nothing; /terms names the food data's source.
 */

type Locale = "ja" | "en";

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

const COPY = {
  ja: {
    rice: "ごはん(精白米)",
    typical: "サラダチキン(プレーン)",
    own: "自家製グラノーラ",
    derived: "算出",
    mext: "出典: 日本食品標準成分表(八訂)増補2023年",
    added: "糖質・表示名・目安量は Steadum が追加",
    typicalLine: "代表的な表示値",
    details: "栄養値の詳細",
    termsTitle: "食品データの出典",
    termsItems: ["成分表の食品の栄養値は、日本食品標準成分表（八訂）増補2023年から引用しています。", "料理の値と目安量は Steadum の推計です。"],
  },
  en: {
    rice: "Cooked white rice",
    typical: "Ready-to-eat chicken breast, plain",
    own: "Homemade granola",
    derived: "calculated",
    mext: "Source: Standard Tables of Food Composition in Japan (8th rev., 2023 suppl.), MEXT",
    added: "Sugar, display names and portions added by Steadum",
    typicalLine: "Typical label values",
    details: "Nutrition details",
    termsTitle: "Food data sources",
    termsItems: [
      "Values of foods from the food tables are cited from the Standard Tables of Food Composition in Japan (8th rev., 2023 suppl.), MEXT.",
      "Dish values and portions are Steadum's estimates.",
    ],
  },
} as const;

/** A past day, not the run date (lessons: a fixture must not use today). */
const DAY = "2026-12-20";
const OWN_DAY = "2026-12-21";

async function setUp(page: Page, context: BrowserContext, locale: Locale) {
  await signIn(context);
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(response.status()).toBe(200);
  }
}

async function commonFoodId(page: Page, locale: Locale, name: string): Promise<string> {
  const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent(name)}`);
  expect(response.status()).toBe(200);
  const { items } = (await response.json()) as { items: { id: string; name: string; nameEn: string | null; common: boolean }[] };
  const found = items.find((food) => food.common && (locale === "ja" ? food.name : food.nameEn) === name);
  if (!found) throw new Error(`no common food ${name}`);
  return found.id;
}

async function ownFood(page: Page, locale: Locale): Promise<string> {
  const response = await page.request.post("/api/v1/foods", {
    headers: headers(),
    data: { name: COPY[locale].own, baseUnit: "g", calories: 450, proteinG: 10, fatG: 18, carbG: 62, sugarG: 20, fiberG: 7, saltG: 0.3 },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function logEntry(page: Page, foodId: string, localDate: string) {
  const response = await page.request.post("/api/v1/food-entries", { headers: headers(), data: { localDate, meal: "breakfast", foodId, quantity: 150 } });
  expect(response.status()).toBe(201);
}

/** The nutrients whose value carries the 「算出」 tag, by data-nutrient. */
async function taggedNutrients(list: Locator): Promise<string[]> {
  await expect(list.locator(".fd-nutrients__item")).toHaveCount(7);
  return list.locator(".fd-nutrients__item").evaluateAll((items) => items.filter((item) => item.querySelector(".fd-derived")).map((item) => item.getAttribute("data-nutrient") ?? ""));
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const wide = [...document.querySelectorAll(".fd-nutrients__item, .fd-source, .fd-derived, .legal-section")].filter((node) => node.scrollWidth > node.clientWidth + 1);
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, wide: wide.map((node) => node.className) };
  });
  expect(overflow).toEqual({ page: 0, wide: [] });
}

// 320px: the narrowest supported width (lessons: layout changes are checked below 390 too).
for (const width of [320, 390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    const copy = COPY[locale];

    test.describe(`provenance at ${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("a table food's page tags only the derived sugar and cites the tables with what Steadum added", async ({ page, context }) => {
        await setUp(page, context, locale);
        await page.goto(`/meals/foods/${await commonFoodId(page, locale, copy.rice)}`);
        const main = page.locator("main");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.rice);
        const list = main.locator(".fd-nutrients");
        expect(await taggedNutrients(list)).toEqual(["sugarG"]);
        const tag = list.locator('[data-nutrient="sugarG"] .fd-derived');
        await expect(tag).toHaveText(copy.derived);
        await expect(tag).toBeVisible();
        // Under the value, not beside it.
        const value = await list.locator('[data-nutrient="sugarG"] .fd-value').boundingBox();
        const under = await tag.boundingBox();
        expect(under!.y).toBeGreaterThanOrEqual(value!.y + value!.height - 1);
        // The tag makes its tile taller, not its row's other figures lower: 食物繊維 shares 糖質's row at every width.
        const fiber = await list.locator('[data-nutrient="fiberG"] .fd-value').boundingBox();
        expect(Math.abs(fiber!.y - value!.y)).toBeLessThanOrEqual(1);

        const lines = main.locator(".fd-source");
        await expect(lines).toHaveText([copy.mext, copy.added]);
        await expect(lines.first()).toBeVisible();
        // After the nutrients it cites.
        const tiles = await list.boundingBox();
        expect((await lines.first().boundingBox())!.y).toBeGreaterThanOrEqual(tiles!.y + tiles!.height);
        await expectNoOverflow(page);
      });

      test("a typical food's page says typical label values and does not cite the tables; an own food's page says nothing", async ({ page, context }) => {
        await setUp(page, context, locale);
        await page.goto(`/meals/foods/${await commonFoodId(page, locale, copy.typical)}`);
        const main = page.locator("main");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.typical);
        expect(await taggedNutrients(main.locator(".fd-nutrients"))).toEqual([]);
        await expect(main.locator(".fd-source")).toHaveText([copy.typicalLine]);
        await expect(main.locator(".fd-source").first()).toBeVisible();

        await page.goto(`/meals/foods/${await ownFood(page, locale)}`);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy.own);
        // The own food's page is its edit form: wait for it before asserting what is absent.
        await expect(main.getByRole("textbox").first()).toBeVisible();
        await expect(main.locator(".fd-source")).toHaveCount(0);
        await expect(main.locator(".fd-derived")).toHaveCount(0);
      });

      test("a day with a table food's entry tags its derived sugar and cites the tables once; a day of own foods does not", async ({ page, context }) => {
        await setUp(page, context, locale);
        await logEntry(page, await commonFoodId(page, locale, copy.rice), DAY);
        await logEntry(page, await ownFood(page, locale), DAY);
        await page.goto(`/meals/${DAY}`);
        const main = page.locator("main");
        const riceRow = main.locator("li.ml-entry", { hasText: copy.rice });
        await expect(riceRow).toBeVisible();
        await riceRow.getByText(copy.details, { exact: true }).click();
        expect(await taggedNutrients(riceRow.locator(".fd-nutrients"))).toEqual(["sugarG"]);
        await expect(riceRow.locator('[data-nutrient="sugarG"] .fd-derived')).toBeVisible();
        const ownRow = main.locator("li.ml-entry", { hasText: copy.own });
        await ownRow.getByText(copy.details, { exact: true }).click();
        expect(await taggedNutrients(ownRow.locator(".fd-nutrients"))).toEqual([]);

        const source = main.locator(".fd-source");
        await expect(source).toHaveText([copy.mext]);
        await expect(source).toBeVisible();
        // After the meals it cites, not inside an entry.
        expect(await source.evaluate((el) => el.closest(".ml-entry, .ml-meals"))).toBeNull();
        const meals = await main.locator(".ml-meals").boundingBox();
        expect((await source.boundingBox())!.y).toBeGreaterThanOrEqual(meals!.y + meals!.height);
        await expectNoOverflow(page);

        await logEntry(page, await ownFood(page, locale), OWN_DAY);
        await page.goto(`/meals/${OWN_DAY}`);
        await expect(main.locator("li.ml-entry", { hasText: copy.own }).first()).toBeVisible();
        await expect(main.locator(".fd-source")).toHaveCount(0);
      });

      test("/terms names the food data's source with the MEXT citation", async ({ page, context }) => {
        await context.addCookies([{ name: "steadum_locale", value: locale, url: process.env.E2E_BASE_URL! }]);
        await page.goto("/terms");
        const section = page.getByRole("region", { name: copy.termsTitle, exact: true });
        await expect(section.getByRole("heading", { level: 2 })).toHaveText(copy.termsTitle);
        await expect(section.getByRole("listitem")).toHaveText([...copy.termsItems]);
        await expect(section.getByRole("listitem").first()).toBeVisible();
        await expectNoOverflow(page);
      });
    });
  }
}
