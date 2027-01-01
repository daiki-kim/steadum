import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { dayIn, dayText } from "../support/day-text";
import { signIn, signInAgain } from "../support/login";
import { expectTapTargets, openSettingsPage } from "./settings-e2e";

/**
 * Settings' 言語とタイムゾーン page (B-007, DESIGN-6) against the production build: real session, real
 * `/api/v1/profile`, this run's database. Each test signs in as its own user.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

type Row = {
  locale: string;
  timezone: string;
  height_cm: string | null;
  birth_date: string | null;
  bmr_sex: string | null;
  activity_factor: string | null;
  version: number;
};

async function profileOf(owner: string): Promise<Row> {
  const [row] = await sql<Row[]>`
    SELECT locale, timezone, height_cm::text, birth_date::text, bmr_sex, activity_factor::text, version
    FROM profiles WHERE owner_id = ${owner}`;
  return row!;
}

/** The save status right under a field: the field's `.settings-field` wrapper. */
function fieldOf(page: Page, label: string | RegExp): Locator {
  return page.locator(".settings-field").filter({ has: page.getByLabel(label, { exact: true }) });
}

function statusOf(page: Page, label: string): Locator {
  return fieldOf(page, label).locator(".ui-save-status");
}

/** The settings screen's date label for `timeZone` at `now` (2026/11/29 with the weekday, UX-6). */
function dateLabelIn(timeZone: string, now: Date): string {
  return dayText(dayIn(timeZone, now));
}

/**
 * "Today in this time zone" is rendered on the server with its real clock
 * (page.clock cannot reach it), so the expected date is recomputed from the real
 * time on every retry: a page still showing the previous zone's date keeps
 * failing, and a date rolling over while waiting is followed instead of flaking.
 */
async function expectTodayIn(today: Locator, timeZone: string) {
  await expect(async () => {
    expect(await today.textContent()).toBe(`このタイムゾーンでの今日: ${dateLabelIn(timeZone, new Date())}`);
  }).toPass({ timeout: 10_000 });
}

async function openSettings(page: Page) {
  await openSettingsPage(page, "locale");
  await expect(page.getByLabel("タイムゾーン", { exact: true })).toBeVisible();
}

test("the language changes the UI at once, is stored in the profile, and is kept after signing in again", async ({ browser, page, context, baseURL }) => {
  const { userId } = await signIn(context);
  await openSettings(page);
  await expect(page.getByLabel("タイムゾーン", { exact: true })).toHaveValue("Asia/Tokyo");
  await expect(page.getByRole("radio", { name: "日本語" })).toHaveAttribute("aria-checked", "true");

  await page.getByRole("radio", { name: "English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Language and time zone");
  await expect(page.getByRole("radio", { name: "English" })).toHaveAttribute("aria-checked", "true");
  await expect(page).toHaveURL(/\/settings\/locale$/);
  expect((await profileOf(userId)).locale).toBe("en");
  // The cookie copy (for screens without a session) follows the saved profile.
  await expect.poll(async () => (await context.cookies()).find((cookie) => cookie.name === "steadum_locale")?.value).toBe("en");

  // After signing out, the login screen (no profile to read) is in English too.
  await page.goto("/settings/account");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  // A new browser (no locale cookie) signing in again as the same user gets English from the profile.
  const fresh = await browser.newContext({ baseURL });
  await signInAgain(fresh, userId);
  const other = await fresh.newPage();
  await other.goto("/today");
  await expect(other.locator("html")).toHaveAttribute("lang", "en");
  await expect(other.getByRole("heading", { level: 1 })).toHaveText("Today");
  await fresh.close();
});
test("the time zone is chosen from a searchable list and re-evaluates today's date", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);
  const select = page.getByLabel("タイムゾーン", { exact: true });
  const today = page.getByTestId("time-zone-today");

  await page.getByLabel("タイムゾーンを検索").fill("kiritimati");
  // The selected zone stays listed while the search narrows the rest.
  await expect(select.locator("option")).toHaveText(["Asia/Tokyo (UTC+09:00)", /^Pacific\/Kiritimati \(UTC\+14:00\)$/]);
  await select.focus();
  await select.selectOption("Pacific/Kiritimati");
  // Not saved on change: only once the choice is confirmed by leaving the select.
  await expect(statusOf(page, "タイムゾーン")).toHaveAttribute("data-state", "editing");
  expect((await profileOf(userId)).timezone).toBe("Asia/Tokyo");
  await select.blur();
  await expect(statusOf(page, "タイムゾーン")).toHaveAttribute("data-state", "saved");
  expect((await profileOf(userId)).timezone).toBe("Pacific/Kiritimati");
  // The date is re-rendered by the server after the save: wait for the new zone's date before reading it.
  await expectTodayIn(today, "Pacific/Kiritimati");
  const kiritimati = await today.textContent();

  // UTC+14 and UTC-11 are 25 hours apart, so their dates always differ.
  await page.getByLabel("タイムゾーンを検索").fill("pago");
  await select.selectOption("Pacific/Pago_Pago");
  await select.press("Enter");
  await expect(statusOf(page, "タイムゾーン")).toHaveAttribute("data-state", "saved");
  expect((await profileOf(userId)).version).toBe(3);
  await expect(today).not.toHaveText(kiritimati!);
  await expectTodayIn(today, "Pacific/Pago_Pago");

  // Moving through the zones (each step a change event, as arrow keys on a closed
  // select do on Windows/Linux) saves nothing until the choice is confirmed.
  await page.getByLabel("タイムゾーンを検索").fill("");
  await select.focus();
  await select.selectOption("Pacific/Palau");
  await select.selectOption("Pacific/Pitcairn");
  await expect(statusOf(page, "タイムゾーン")).toHaveAttribute("data-state", "editing");
  expect((await profileOf(userId)).version).toBe(3);
  await select.selectOption("Pacific/Pago_Pago");
  await select.blur();
  await expect(statusOf(page, "タイムゾーン")).not.toHaveAttribute("data-state", "editing");

  // "No match" is announced through a live region.
  const result = page.getByTestId("time-zone-search-result");
  await expect(result).toHaveAttribute("role", "status");
  await expect(result).toHaveText("");
  await page.getByLabel("タイムゾーンを検索").fill("no such place");
  await expect(result).toHaveText(/一致するタイムゾーンはありません/);

  await page.reload();
  await expect(select).toHaveValue("Pacific/Pago_Pago");
});
test("the locale controls are 44px tap targets with a visible focus outline", async ({ page, context }) => {
  await signIn(context);
  for (const viewport of [
    { width: 320, height: 700 },
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await openSettings(page);
    const controls = [page.getByRole("radio", { name: "English" }), page.getByLabel("タイムゾーンを検索"), page.getByLabel("タイムゾーン", { exact: true }), page.getByRole("link", { name: "設定へ戻る" })];
    await expectTapTargets(page, controls, viewport.width);
  }
});

test.describe("「このタイムゾーンでの今日」 across midnight", () => {
  // The device's zone differs from the owner's (Asia/Tokyo): a today read in the device's zone stays on the old day (GAP-9).
  test.use({ timezoneId: "UTC" });

  test("left open across midnight, 「このタイムゾーンでの今日」 moves to the new day (page.clock, a day other than the run's)", async ({ page, context }) => {
    await signIn(context);
    // Asia/Tokyo (the default zone), 30 seconds before midnight on a day far from the run's.
    const before = new Date(Date.now() - 50 * 86_400_000);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(before);
    const evening = new Date(`${day}T23:59:30+09:00`);
    await page.clock.install({ time: evening });
    await openSettings(page);
    const today = page.getByTestId("time-zone-today");
    await expect(today).toHaveText(`このタイムゾーンでの今日: ${dateLabelIn("Asia/Tokyo", evening)}`);
    await expect(today).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(today).toHaveText(`このタイムゾーンでの今日: ${dateLabelIn("Asia/Tokyo", new Date(evening.getTime() + 90_000))}`);
    await expect(today).toBeVisible();
  });
});
