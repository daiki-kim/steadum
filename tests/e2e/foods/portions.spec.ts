import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { entryRow } from "../meals/support";

/**
 * FOOD-14 (DESIGN-8 4): a table food's natural portion is an estimate, shown
 * with 「約」 / "about" before its grams in the result row, on the amount
 * step's chip and on the entry logged from it (kept after a reload: the
 * server stores the mark). Against the production build and the seeded
 * portions (おにぎり(具なし): 1個 100 g, 170 kcal per 100 g).
 */

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

type Locale = "ja" | "en";

const TEXT = {
  ja: {
    add: "朝食に追加",
    dialog: "食品を追加",
    search: "食品を検索",
    query: "おにぎり",
    food: "おにぎり(具なし)",
    select: "おにぎり(具なし)を選ぶ",
    chosen: "選んだ食品",
    row: "1個 約 100 g 170 kcal",
    chip: "1個 約 100 g",
    amount: "摂取量",
    save: "朝食に記録する",
    meal: "朝食",
    entry: "約 100 g",
    typed: "120 g",
    correct: "おにぎり(具なし)を訂正",
    correction: "記録を訂正",
    saveCorrection: "訂正を保存",
  },
  en: {
    add: "Add to Breakfast",
    dialog: "Add food",
    search: "Search foods",
    query: "rice ball",
    food: "Rice ball, plain",
    select: "Choose Rice ball, plain",
    chosen: "Chosen food",
    row: "1 rice ball about 100 g 170 kcal",
    chip: "1 rice ball about 100 g",
    amount: "Amount",
    save: "Log to Breakfast",
    meal: "Breakfast",
    entry: "about 100 g",
    typed: "120 g",
    correct: "Correct Rice ball, plain",
    correction: "Correct entry",
    saveCorrection: "Save correction",
  },
} as const;

async function openAdd(page: Page, context: Parameters<typeof signIn>[0], locale: Locale) {
  await signIn(context);
  if (locale === "en") {
    const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(response.status()).toBe(200);
  }
  await page.goto("/meals");
  await page.getByRole("button", { name: TEXT[locale].add, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: TEXT[locale].dialog });
  await expect(dialog).toBeVisible();
  return dialog;
}

const row = (dialog: Locator, locale: Locale) => dialog.locator("li.ui-list-row", { has: dialog.page().getByRole("button", { name: TEXT[locale].select, exact: true }) });

async function expectNoOverflow(page: Page, scope: Locator) {
  const overflow = await scope.evaluate((el) => {
    const wide = [el, ...el.querySelectorAll(".ui-list-row, .ui-list-row__meta, .fd-chips, .ui-chip")].filter((node) => node.scrollWidth > node.clientWidth + 1);
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, wide: wide.map((node) => node.className) };
  });
  expect(overflow).toEqual({ page: 0, wide: [] });
}

/** Chooses the food, takes its portion and logs it; returns the chip. */
async function logPortion(dialog: Locator, locale: Locale) {
  await dialog.getByLabel(TEXT[locale].search).fill(TEXT[locale].query);
  await dialog.getByRole("button", { name: TEXT[locale].select, exact: true }).click();
  const chosen = dialog.getByRole("group", { name: TEXT[locale].chosen });
  const chip = chosen.getByRole("button", { name: TEXT[locale].chip, exact: true });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(chosen.getByLabel(TEXT[locale].amount)).toHaveValue("100");
  return { chosen, chip };
}

for (const width of [390, 1280]) {
  for (const locale of ["ja", "en"] as const) {
    test.describe(`estimated portions at ${width}px ${locale}`, () => {
      test.use({ viewport: { width, height: 900 } });

      test("read 約 in the row and on the chip, and the entry logged from the portion keeps it", async ({ page, context }) => {
        const dialog = await openAdd(page, context, locale);
        await dialog.getByLabel(TEXT[locale].search).fill(TEXT[locale].query);
        const meta = row(dialog, locale).locator(".ui-list-row__meta");
        await expect(meta.first()).toHaveText(TEXT[locale].row);
        await expect(meta.first()).toBeVisible();
        await expectNoOverflow(page, dialog);

        const { chosen, chip } = await logPortion(dialog, locale);
        await expect(chip).toBeVisible();
        await expectNoOverflow(page, dialog);
        await chosen.getByRole("button", { name: TEXT[locale].save, exact: true }).click();
        await expect(dialog).toHaveCount(0);

        const entry = entryRow(page, TEXT[locale].meal, TEXT[locale].food);
        const amount = entry.locator(".ui-list-row__meta");
        await expect(amount).toContainText(TEXT[locale].entry);
        await expect(amount).toBeVisible();
        await page.reload();
        await expect(entryRow(page, TEXT[locale].meal, TEXT[locale].food).locator(".ui-list-row__meta")).toContainText(TEXT[locale].entry);
      });

      test("an amount typed over the portion is logged without 約, and a correction to the portion marks it", async ({ page, context }) => {
        const dialog = await openAdd(page, context, locale);
        const { chosen, chip } = await logPortion(dialog, locale);
        await chosen.getByLabel(TEXT[locale].amount).fill("120");
        await expect(chip).toHaveAttribute("aria-pressed", "false");
        await chosen.getByRole("button", { name: TEXT[locale].save, exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const amount = entryRow(page, TEXT[locale].meal, TEXT[locale].food).locator(".ui-list-row__meta");
        await expect(amount).toContainText(TEXT[locale].typed);
        await expect(amount).not.toContainText(locale === "ja" ? "約" : "about");

        await entryRow(page, TEXT[locale].meal, TEXT[locale].food).getByRole("button", { name: TEXT[locale].correct }).click();
        const correction = page.getByRole("dialog", { name: TEXT[locale].correction });
        const portion = correction.getByRole("button", { name: TEXT[locale].chip, exact: true });
        await expect(portion).toHaveAttribute("aria-pressed", "false");
        await portion.click();
        await correction.getByRole("button", { name: TEXT[locale].saveCorrection }).click();
        await expect(correction).toHaveCount(0);
        await expect(amount).toContainText(TEXT[locale].entry);
        await page.reload();
        await expect(entryRow(page, TEXT[locale].meal, TEXT[locale].food).locator(".ui-list-row__meta")).toContainText(TEXT[locale].entry);
      });
    });
  }
}

test.describe("a table food's page", () => {
  test("lists its estimated portions with 約", async ({ page, context }) => {
    await signIn(context);
    const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent("おにぎり(具なし)")}`);
    const { items } = (await response.json()) as { items: { id: string; name: string; common: boolean }[] };
    await page.goto(`/meals/foods/${items.find((food) => food.common && food.name === "おにぎり(具なし)")!.id}`);
    const candidates = page.getByRole("list", { name: "換算候補" });
    await expect(candidates.getByRole("listitem")).toHaveCount(1);
    await expect(candidates.getByRole("listitem").first()).toContainText("1個");
    await expect(candidates.getByRole("listitem").first()).toContainText("約 100 g ·");
  });
});

/** The entry rows' meta lines as laid out: the text of each line box, in order. */
async function metaLines(page: Page) {
  return page.locator(".ml-entry .ui-list-row__meta").evaluateAll((metas) =>
    metas.map((meta) => {
      const lines: { top: number; text: string }[] = [];
      const walker = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        for (let i = 0; i < text.length; i++) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getBoundingClientRect();
          if (rect.width === 0) continue;
          const line = lines.find((candidate) => Math.abs(candidate.top - rect.top) < 4);
          if (line) line.text += text[i];
          else lines.push({ top: rect.top, text: text[i]! });
        }
      }
      return lines.map((line) => line.text.trim());
    }),
  );
}

for (const locale of ["ja", "en"] as const) {
  test(`${locale}: a record typed at the portion's grams opens with the portion not taken, and taking it gives the record 約`, async ({ page, context }) => {
    const dialog = await openAdd(page, context, locale);
    await dialog.getByLabel(TEXT[locale].search).fill(TEXT[locale].query);
    await dialog.getByRole("button", { name: TEXT[locale].select, exact: true }).click();
    const chosen = dialog.getByRole("group", { name: TEXT[locale].chosen });
    await chosen.getByLabel(TEXT[locale].amount).fill("100");
    await chosen.getByRole("button", { name: TEXT[locale].save, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const amount = entryRow(page, TEXT[locale].meal, TEXT[locale].food).locator(".ui-list-row__meta");
    await expect(amount).toContainText("100 g");
    await expect(amount).not.toContainText(locale === "ja" ? "約" : "about");

    await entryRow(page, TEXT[locale].meal, TEXT[locale].food).getByRole("button", { name: TEXT[locale].correct }).click();
    const correction = page.getByRole("dialog", { name: TEXT[locale].correction });
    const portion = correction.getByRole("button", { name: TEXT[locale].chip, exact: true });
    // Pressed would claim 約 for a record saved without it.
    await expect(portion).toHaveAttribute("aria-pressed", "false");
    await portion.click();
    await expect(portion).toHaveAttribute("aria-pressed", "true");
    await correction.getByRole("button", { name: TEXT[locale].saveCorrection }).click();
    await expect(correction).toHaveCount(0);
    await expect(amount).toContainText(TEXT[locale].entry);
    await page.reload();
    await expect(entryRow(page, TEXT[locale].meal, TEXT[locale].food).locator(".ui-list-row__meta")).toContainText(TEXT[locale].entry);
  });
}

for (const width of [320, 344, 360]) {
  test.describe(`narrow portions at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    for (const locale of ["ja", "en"] as const) {
      test(`${locale}: an entry's amount line wraps only between its figures, never inside 「約 100 g」 or 「C 39.4 g」`, async ({ page, context }) => {
        const dialog = await openAdd(page, context, locale);
        await logPortion(dialog, locale);
        await dialog.getByRole("button", { name: TEXT[locale].save, exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const meta = entryRow(page, TEXT[locale].meal, TEXT[locale].food).locator(".ui-list-row__meta");
        await expect(meta).toContainText(TEXT[locale].entry);
        const lines = (await metaLines(page)).flat();
        expect(lines.length).toBeGreaterThan(0);
        // A figure never starts a line without its letter or 約, and a unit never sits alone on one.
        for (const line of lines) {
          expect(line, JSON.stringify(lines)).not.toMatch(/^(g|kcal|[\d.]+)(\s|$)/);
          expect(line, JSON.stringify(lines)).not.toMatch(/(約|about|[PFC]|[\d.]+)$/);
        }
      });
    }

    for (const locale of ["ja", "en"] as const) {
      test(`${locale}: the row and the chip with 約 stay inside the dialog`, async ({ page, context }) => {
        const dialog = await openAdd(page, context, locale);
        await dialog.getByLabel(TEXT[locale].search).fill(TEXT[locale].query);
        await expect(row(dialog, locale).locator(".ui-list-row__meta").first()).toHaveText(TEXT[locale].row);
        await expectNoOverflow(page, dialog);
        await logPortion(dialog, locale);
        await expectNoOverflow(page, dialog);
      });
    }
  });
}
