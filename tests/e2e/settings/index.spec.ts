import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { E2E_ALLOWED_EMAIL } from "../global-setup";
import { signIn } from "../support/login";
import { backToList, categoryRow, ownerToday, patchProfile, putBodyRecord, SETTINGS_PAGES, type SettingsPage } from "./settings-e2e";

/**
 * The Settings list (DESIGN-6) against the production build: each category is a row that opens its own page,
 * with the current value under its name. Every test signs in as its own user (the admin's address, so the
 * 管理 row is there too: a member's list is in admin.spec.ts).
 */

const ORDER: SettingsPage[] = ["locale", "metabolism", "guide", "account", "export", "deleteAccount"];
const rows = (page: Page) => page.locator("#main .ui-list-row");
const valueOf = (page: Page, name: string) => categoryRow(page, name).locator(".ui-list-row__meta");

async function openList(page: Page) {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1, name: "設定", exact: true })).toBeVisible();
}

test("each category row shows its current value and opens its page, which leads back to the list", async ({ page, context }) => {
  await signIn(context);
  await openList(page);
  await expect(page).toHaveTitle("設定 | Steadum");
  // Six categories in three groups of rows, then 管理 for the admin (spec 12.1), each group a card with no title.
  await expect(rows(page).locator(".ui-list-row__title")).toHaveText([...ORDER.map((key) => SETTINGS_PAGES[key].ja), "管理"]);
  const cards = page.locator("#main .ui-card");
  await expect(cards).toHaveCount(3);
  expect(await cards.evaluateAll((all) => all.map((card) => card.querySelectorAll(".ui-list-row").length))).toEqual([3, 3, 1]);
  await expect(page.locator("#main .ui-card__title")).toHaveCount(0);

  // A first sign-in in Japanese: the language and the zone, nothing calculated, this session's email.
  await expect(valueOf(page, "言語とタイムゾーン")).toHaveText("日本語 · Asia/Tokyo");
  await expect(valueOf(page, "BMR・TDEE")).toHaveText("未計算");
  await expect(valueOf(page, "アカウント")).toHaveText(E2E_ALLOWED_EMAIL);
  for (const name of ["はじめのガイド", "データのエクスポート", "退会", "管理"]) await expect(valueOf(page, name)).toHaveCount(0);

  // Each row is one link named by its whole text (the visible name first, WCAG 2.5.3), to its own page.
  for (const key of ORDER) {
    const { path, ja } = SETTINGS_PAGES[key];
    const link = categoryRow(page, ja).getByRole("link");
    await expect(link).toHaveAttribute("href", path);
    expect(await link.evaluate((el) => el.textContent ?? "")).toMatch(new RegExp(`^${ja.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(ja);
    await expect(page).toHaveTitle(`${ja} | Steadum`);
    // A reload restores the page; Back returns to the list and Forward to the page again.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(ja);
    await page.goBack();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("設定");
    await page.goForward();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(ja);
    const back = page.getByRole("link", { name: "設定へ戻る" });
    expect((await back.boundingBox())!.height, `back link on ${path}`).toBeGreaterThanOrEqual(44);
    await backToList(page);
  }

  // The BMR row follows the inputs: BMR alone without an activity factor, TDEE once it is set.
  const today = await ownerToday(page);
  await patchProfile(page, { heightCm: 175, birthDate: `${Number(today.slice(0, 4)) - 30}-01-01`, bmrSex: "male" });
  expect((await putBodyRecord(page, today, { weightKg: 70, bodyFatPercent: null, version: null })).status()).toBe(201);
  await openList(page);
  // 10×70 + 6.25×175 − 5×30 + 5 = 1648.75 → 1,649; × 1.55 = 2555.56 → 2,556
  await expect(valueOf(page, "BMR・TDEE")).toHaveText("BMR 1,649 kcal/日");
  await patchProfile(page, { activityFactor: 1.55 });
  await openList(page);
  await expect(valueOf(page, "BMR・TDEE")).toHaveText("TDEE 2,556 kcal/日");
});

test("no category or Settings page has a display name field", async ({ page, context }) => {
  await signIn(context);
  // No display name is kept (SEC-7): neither the list nor any page has a field or a row for one.
  for (const path of ["/settings", ...ORDER.map((key) => SETTINGS_PAGES[key].path)]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("#main")).not.toContainText("表示名");
    await expect(page.getByLabel(/表示名/)).toHaveCount(0);
  }
  // The detector sees the words where they are (the unsent-changes link label uses them in a unit test, not here): a sanity check.
  await page.goto("/settings/locale");
  await expect(page.locator("#main")).toContainText("言語");
});

test.describe("the list and its pages in English", () => {
  test("rows, values and titles read in English", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/settings");
    await patchProfile(page, { locale: "en" });
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings", exact: true })).toBeVisible();
    await expect(rows(page).locator(".ui-list-row__title")).toHaveText([...ORDER.map((key) => SETTINGS_PAGES[key].en), "Admin"]);
    await expect(valueOf(page, "Language and time zone")).toHaveText("English · Asia/Tokyo");
    await expect(valueOf(page, "BMR & TDEE")).toHaveText("Not calculated");
    await categoryRow(page, "BMR & TDEE").getByRole("link").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("BMR & TDEE");
    await expect(page).toHaveTitle("BMR & TDEE | Steadum");
    await backToList(page, "en");
  });
});

test("rows are 44px or taller and 8px apart, in one column at most 720px wide at every width", async ({ page, context }) => {
  await signIn(context);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await openList(page);
    await expect(valueOf(page, "アカウント")).toHaveText(E2E_ALLOWED_EMAIL);
    const cards = await page.locator("#main .ui-card").evaluateAll((all) =>
      all.map((card) => ({
        left: card.getBoundingClientRect().left,
        width: card.getBoundingClientRect().width,
        rows: [...card.querySelectorAll(".ui-list-row")].map((row) => {
          const box = row.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, height: box.height };
        }),
      })),
    );
    // No two-column grid: every card starts at one x and the column is the form width.
    expect(new Set(cards.map((card) => Math.round(card.left))).size, `${width}px`).toBe(1);
    for (const card of cards) expect(card.width, `${width}px`).toBeLessThanOrEqual(720);
    for (const card of cards) {
      for (const row of card.rows) expect(row.height, `${width}px`).toBeGreaterThanOrEqual(44);
      for (let i = 1; i < card.rows.length; i++) expect(Math.round(card.rows[i]!.top - card.rows[i - 1]!.bottom), `${width}px`).toBe(8);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
  }
});

test("Settings stays the current navigation item: the page on the list, inside the area on every category page", async ({ page, context }) => {
  await signIn(context);
  for (const viewport of [
    { width: 390, height: 844, nav: ".ui-bottom-nav" },
    { width: 1280, height: 900, nav: ".ui-sidebar" },
  ]) {
    await page.setViewportSize(viewport);
    await openList(page);
    const current = page.locator(`${viewport.nav} a[aria-current]`);
    await expect(current).toHaveText("設定");
    await expect(current).toHaveAttribute("aria-current", "page");
    for (const key of ORDER) {
      await page.goto(SETTINGS_PAGES[key].path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(SETTINGS_PAGES[key].ja);
      await expect(current).toHaveText("設定");
      await expect(current, `${SETTINGS_PAGES[key].path} at ${viewport.width}px`).toHaveAttribute("aria-current", "true");
    }
  }
});

test("a page with one card draws no card title; the BMR・TDEE page titles only its inputs", async ({ page, context }) => {
  await signIn(context);
  for (const key of ["locale", "guide", "account", "export", "deleteAccount"] as const) {
    await page.goto(SETTINGS_PAGES[key].path);
    await expect(page.locator("#main .ui-card").first()).toBeVisible();
    await expect(page.locator("#main .ui-card")).toHaveCount(1);
    await expect(page.locator("#main .ui-card__title"), SETTINGS_PAGES[key].path).toHaveCount(0);
    // The h1 is the only heading with the page's name.
    await expect(page.getByRole("heading", { name: SETTINGS_PAGES[key].ja, exact: true })).toHaveCount(1);
  }
  await page.goto(SETTINGS_PAGES.metabolism.path);
  await expect(page.getByTestId("metabolism-section")).toBeVisible();
  await expect(page.locator("#main .ui-card__title")).toHaveText(["身体情報"]);
});

test("with the profile unreadable the list still opens every page without a value, and the page offers 再試行", async ({ page, context }) => {
  await signIn(context);
  await page.route("**/api/v1/profile", (route) => (route.request().method() === "GET" ? route.fulfill({ status: 503, body: "{}" }) : route.fallback()));
  await openList(page);
  // The rows that read other data keep their values; the two that read the profile have none.
  await expect(valueOf(page, "アカウント")).toHaveText(E2E_ALLOWED_EMAIL);
  await expect(valueOf(page, "言語とタイムゾーン")).toHaveCount(0, { timeout: 20_000 });
  await expect(valueOf(page, "BMR・TDEE")).toHaveCount(0);
  await expect(rows(page)).toHaveCount(7);
  await categoryRow(page, "言語とタイムゾーン").getByRole("link").click();
  await expect(page).toHaveURL(/\/settings\/locale$/);
  await expect(page.locator("#main .ui-unavailable")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#main").getByRole("button", { name: "再試行" })).toBeVisible();
});
