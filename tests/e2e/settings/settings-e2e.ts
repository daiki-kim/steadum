import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect } from "../fixtures";

/**
 * Shared steps of the Settings E2E (DESIGN-6): the list at /settings and one page per category.
 * Each test signs in as its own user first.
 */

export const SETTINGS_PAGES = {
  locale: { path: "/settings/locale", ja: "言語とタイムゾーン", en: "Language and time zone" },
  metabolism: { path: "/settings/metabolism", ja: "BMR・TDEE", en: "BMR & TDEE" },
  guide: { path: "/settings/guide", ja: "はじめのガイド", en: "Getting started" },
  account: { path: "/settings/account", ja: "アカウント", en: "Account" },
  export: { path: "/settings/export", ja: "データのエクスポート", en: "Data export" },
  deleteAccount: { path: "/settings/delete-account", ja: "退会", en: "Delete account" },
} as const;

export type SettingsPage = keyof typeof SETTINGS_PAGES;

/** Opens a category page and waits for its title (the page's own content loads after it). */
export async function openSettingsPage(page: Page, which: SettingsPage, locale: "ja" | "en" = "ja") {
  await page.goto(SETTINGS_PAGES[which].path);
  await expect(page.getByRole("heading", { level: 1, name: SETTINGS_PAGES[which][locale], exact: true })).toBeVisible();
}

/** The row of a category on the list: one link whose name starts with the row's name. */
export function categoryRow(page: Page, name: string): Locator {
  return page.locator("#main .ui-list-row").filter({ has: page.locator(".ui-list-row__title").getByText(name, { exact: true }) });
}

/** Client-side navigation from the list to a category page (the unsent-change queue stays in memory). */
export async function goToCategory(page: Page, which: SettingsPage, locale: "ja" | "en" = "ja") {
  await categoryRow(page, SETTINGS_PAGES[which][locale]).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`${SETTINGS_PAGES[which].path}$`));
  await expect(page.getByRole("heading", { level: 1, name: SETTINGS_PAGES[which][locale], exact: true })).toBeVisible();
}

/** Back to the list through the page's own back link (client-side). */
export async function backToList(page: Page, locale: "ja" | "en" = "ja") {
  await page.getByRole("link", { name: locale === "ja" ? "設定へ戻る" : "Back to Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
}

const origin = () => ({ Origin: process.env.E2E_BASE_URL! });

/** Changes the signed-in user's profile through the API (a partial PATCH on the current version). */
export async function patchProfile(page: Page, body: Record<string, unknown>) {
  const current = await page.request.get("/api/v1/profile");
  const { version } = (await current.json()) as { version: number };
  const res = await page.request.patch("/api/v1/profile", { data: { ...body, version }, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
  expect(res.status()).toBe(200);
}

/** Records (or replaces) a body record of `date` through the API. */
export function putBodyRecord(page: Page, date: string, body: { weightKg: number; bodyFatPercent: number | null; version: number | null }) {
  return page.request.put(`/api/v1/body-records/${date}`, { data: body, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
}

/** Today in the owner's zone, as the API counts it. */
export async function ownerToday(page: Page): Promise<string> {
  const res = await page.request.get("/api/v1/body-records?limit=1");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { today: string }).today;
}

/** Each control is 44px tall with a visible keyboard focus outline, and the page has no sideways scroll. */
export async function expectTapTargets(page: Page, controls: Locator[], width: number) {
  for (const control of controls) {
    const box = await control.boundingBox();
    expect(box!.height, `${await control.evaluate((el) => el.outerHTML.slice(0, 60))} at ${width}px`).toBeGreaterThanOrEqual(44);
    await control.focus();
    // Keyboard focus (`:focus-visible`): focus() after a key press counts as keyboard modality.
    await page.keyboard.press("Shift");
    const outline = await control.evaluate((el) => {
      const style = getComputedStyle(el);
      return `${style.outlineStyle} ${style.outlineWidth}`;
    });
    expect(outline, `${await control.evaluate((el) => el.outerHTML.slice(0, 60))}`).not.toMatch(/^none|\b0px$/);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
}
