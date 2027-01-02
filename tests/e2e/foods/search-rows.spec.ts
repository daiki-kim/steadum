import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * FOOD-12 (DESIGN-8 4, 3.5): the picker's result rows as the DESIGN-8 search
 * mock draws them, against the production build and the seeded MEXT tables:
 * the name, the first portion with its kcal, the per-100 line, the origin
 * badges (成分表 / 自作; the typical seed values carry none), and the source
 * line under the list iff a shown row uses table values. Both languages'
 * terms are searched, so 「rice」 finds ごはん in the Japanese UI.
 */

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

type Locale = "ja" | "en";

const TEXT = {
  ja: { add: "朝食に追加", dialog: "食品を追加", search: "食品を検索", select: (name: string) => `${name}を選ぶ`, noMatch: "条件に合う食品はありません", chosen: "選んだ食品", change: "別の食品を選ぶ" },
  en: { add: "Add to Breakfast", dialog: "Add food", search: "Search foods", select: (name: string) => `Choose ${name}`, noMatch: "No foods match", chosen: "Chosen food", change: "Choose another food" },
} as const;

const RICE = {
  ja: { name: "ごはん(精白米)", portion: "茶碗1杯 約 150 g 234 kcal", per100: "100g あたり 156 kcal", badges: ["成分表"] },
  en: { name: "Cooked white rice", portion: "1 bowl about 150 g 234 kcal", per100: "Per 100 g 156 kcal", badges: ["Food tables"] },
} as const;

const OWN = {
  ja: { name: "パックごはん 200g", serving: "1パック", portion: "1パック 200 g 294 kcal", per100: "100g あたり 147 kcal", badges: ["自作"] },
  en: { name: "Packaged rice 200g", serving: "1 pack", portion: "1 pack 200 g 294 kcal", per100: "Per 100 g 147 kcal", badges: ["Yours"] },
} as const;

const SOURCE = {
  ja: "出典: 日本食品標準成分表(八訂)増補2023年",
  en: "Source: Standard Tables of Food Composition in Japan (8th rev., 2023 suppl.), MEXT",
} as const;

async function setUp(page: Page, context: Parameters<typeof signIn>[0], locale: Locale) {
  await signIn(context);
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(response.status()).toBe(200);
  }
  const own = await page.request.post("/api/v1/foods", {
    headers: headers(),
    data: { name: OWN[locale].name, baseUnit: "g", calories: 147, proteinG: 2.5, fatG: 0.6, carbG: 33, servings: [{ kind: "package", label: OWN[locale].serving, quantity: 200 }] },
  });
  expect(own.status()).toBe(201);
  await page.goto("/meals");
  await page.getByRole("button", { name: TEXT[locale].add, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: TEXT[locale].dialog });
  await expect(dialog).toBeVisible();
  return dialog;
}

// `has` is matched inside each row, so it starts from the page, not from the dialog.
const row = (dialog: Locator, locale: Locale, name: string) => dialog.locator("li.ui-list-row", { has: dialog.page().getByRole("button", { name: TEXT[locale].select(name), exact: true }) });

async function expectRow(row: Locator, expected: { name: string; portion: string; per100: string; badges: readonly string[] }) {
  await expect(row).toBeVisible();
  await expect(row.locator(".ui-list-row__title")).toHaveText(expected.name);
  const meta = row.locator(".ui-list-row__meta");
  await expect(meta).toHaveText([expected.portion, expected.per100]);
  await expect(meta.first()).toBeVisible();
  await expect(row.locator(".ui-badge")).toHaveText([...expected.badges]);
  await expect(row.locator(".ui-badge").first()).toBeVisible();
}

async function expectNoOverflow(page: Page, dialog: Locator) {
  const overflow = await dialog.evaluate((el) => {
    const wide = [el, ...el.querySelectorAll(".ui-list-row, .fd-source, .ui-list-row__meta, .ui-badge")].filter((node) => node.scrollWidth > node.clientWidth + 1);
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, wide: wide.map((node) => node.className) };
  });
  expect(overflow).toEqual({ page: 0, wide: [] });
}

for (const width of [390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`search rows at ${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("own food first, then the table food with its portion, per-100 line and badge; the source line follows the list", async ({ page, context }) => {
        const dialog = await setUp(page, context, locale);
        await dialog.getByLabel(TEXT[locale].search).fill(locale === "ja" ? "ごはん" : "rice");
        const rows = dialog.locator("li.ui-list-row");
        await expect(rows.first()).toContainText(OWN[locale].name);
        await expectRow(rows.first(), OWN[locale]);
        await expectRow(row(dialog, locale, RICE[locale].name), RICE[locale]);

        const source = dialog.locator(".fd-source");
        await expect(source).toHaveText(SOURCE[locale]);
        await expect(source).toBeVisible();
        // After the list, not inside it.
        const list = await dialog.locator(".ui-list").boundingBox();
        const line = await source.boundingBox();
        expect(line!.y).toBeGreaterThanOrEqual(list!.y + list!.height);
        expect(await source.evaluate((el) => el.closest(".ui-list"))).toBeNull();
        await expectNoOverflow(page, dialog);
      });

      test("the amount step cites the tables for a chosen table food, and not for an own food", async ({ page, context }) => {
        const dialog = await setUp(page, context, locale);
        await dialog.getByLabel(TEXT[locale].search).fill(locale === "ja" ? "ごはん" : "rice");
        await dialog.getByRole("button", { name: TEXT[locale].select(RICE[locale].name), exact: true }).click();
        const chosen = dialog.getByRole("group", { name: TEXT[locale].chosen });
        await expect(chosen).toContainText(RICE[locale].name);
        const source = chosen.locator(".fd-source");
        await expect(source).toHaveText(SOURCE[locale]);
        await expect(source).toBeVisible();
        await expect(dialog.locator(".fd-source")).toHaveCount(1);
        await expectNoOverflow(page, dialog);

        await chosen.getByRole("button", { name: TEXT[locale].change }).click();
        await dialog.getByLabel(TEXT[locale].search).fill(OWN[locale].name);
        await dialog.getByRole("button", { name: TEXT[locale].select(OWN[locale].name), exact: true }).click();
        await expect(dialog.getByRole("group", { name: TEXT[locale].chosen })).toContainText(OWN[locale].name);
        await expect(dialog.locator(".fd-source")).toHaveCount(0);
      });

      test("no source line when no shown row uses the tables, and none when nothing matches", async ({ page, context }) => {
        const dialog = await setUp(page, context, locale);
        const field = dialog.getByLabel(TEXT[locale].search);
        // Only the own food matches: no table values on screen.
        await field.fill(OWN[locale].name);
        await expect(dialog.locator("li.ui-list-row")).toHaveCount(1);
        await expect(dialog.locator("li.ui-list-row").first()).toContainText(OWN[locale].name);
        await expect(dialog.locator(".fd-source")).toHaveCount(0);

        await field.fill("zzzzqqq");
        await expect(dialog.getByRole("heading", { name: TEXT[locale].noMatch })).toBeVisible();
        await expect(dialog.locator(".fd-source")).toHaveCount(0);
      });
    });
  }
}

test.describe("both languages' terms", () => {
  test("「rice」 in the Japanese UI finds ごはん(精白米), and ﾌﾞﾛｯｺﾘｰ finds ブロッコリー(生)", async ({ page, context }) => {
    const dialog = await setUp(page, context, "ja");
    const field = dialog.getByLabel(TEXT.ja.search);
    await field.fill("rice");
    await expectRow(row(dialog, "ja", RICE.ja.name), RICE.ja);
    await field.fill("ﾌﾞﾛｯｺﾘｰ");
    await expect(row(dialog, "ja", "ブロッコリー(生)")).toBeVisible();
    await expect(row(dialog, "ja", "ブロッコリー(生)").locator(".ui-badge")).toHaveText(["成分表"]);
  });
});

for (const width of [320, 344, 360]) {
  test.describe(`narrow rows at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    for (const locale of ["ja", "en"] as const) {
      test(`${locale}: rows, badges and the source line stay inside the dialog`, async ({ page, context }) => {
        const dialog = await setUp(page, context, locale);
        await dialog.getByLabel(TEXT[locale].search).fill(locale === "ja" ? "ごはん" : "rice");
        await expect(row(dialog, locale, RICE[locale].name)).toBeVisible();
        await expect(dialog.locator(".fd-source")).toBeVisible();
        await expectNoOverflow(page, dialog);
      });
    }
  });
}
