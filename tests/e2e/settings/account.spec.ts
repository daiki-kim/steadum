import type { Dialog, Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { E2E_ALLOWED_EMAIL } from "../global-setup";
import { sessionCount, signIn, signInAgain } from "../support/login";
import { expectTapTargets, goToCategory, openSettingsPage } from "./settings-e2e";

/**
 * Settings' アカウント page (B-004, B-006, DESIGN-6) against the production build: this session's Google
 * account and sign-out, with the changes a BMR・TDEE field left unsent. Each test signs in as its own user.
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

async function openAccount(page: Page) {
  await openSettingsPage(page, "account");
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();
}

/**
 * Leaves the BMR・TDEE page for the アカウント page through the list, client-side, so the change that could not be
 * sent stays in this tab's queue as it would for a user.
 */
async function toAccount(page: Page) {
  await page.getByRole("link", { name: "設定へ戻る" }).click();
  await goToCategory(page, "account");
}

async function unsentActivityFactor(page: Page, value: string) {
  await openSettingsPage(page, "metabolism");
  await page.getByLabel("活動係数(任意)", { exact: true }).fill(value);
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  await expect(statusOf(page, "活動係数(任意)")).toHaveAttribute("data-state", "networkError");
}

test("the account page shows this session's Google account", async ({ page, context }) => {
  await signIn(context);
  await openAccount(page);
  await expect(page.getByText("Google アカウント", { exact: true })).toBeVisible();
  await expect(page.getByTestId("google-account")).toHaveText(E2E_ALLOWED_EMAIL);
  await expect(page.getByTestId("google-account")).toBeVisible();
});

test("the account controls are 44px tap targets with a visible focus outline", async ({ page, context }) => {
  await signIn(context);
  for (const viewport of [
    { width: 320, height: 700 },
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await openAccount(page);
    await expectTapTargets(page, [page.getByRole("button", { name: "ログアウト" }), page.getByRole("link", { name: "設定へ戻る" })], viewport.width);
  }
});

test("signing out ends this device's session and opens the login screen", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openAccount(page);
  expect(await sessionCount(userId)).toBe(1);

  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await sessionCount(userId)).toBe(0);
  await page.goto("/settings/account");
  await expect(page).toHaveURL(/\/login/);
});
test("signing out with an unsent change asks first, then forgets the change", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await page.route("**/api/v1/profile", (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback()));
  await unsentActivityFactor(page, "1.45");
  await toAccount(page);

  const logout = page.getByRole("button", { name: "ログアウト" });
  await logout.click();
  const dialog = page.getByRole("dialog", { name: "未送信の変更を破棄してログアウトしますか" });
  await expect(dialog).toBeVisible();
  // Escape keeps the user signed in with the change still unsent.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(logout).toBeFocused();
  expect(await sessionCount(userId)).toBe(1);
  await expect(page.getByRole("region", { name: /未送信の変更が 1 件あります/ })).toBeVisible();

  const prompts: string[] = [];
  page.on("dialog", (prompt: Dialog) => {
    prompts.push(prompt.type());
    void prompt.accept();
  });
  // The first sign-out attempt fails: the change is gone already, and the message says so.
  await page.route("**/api/v1/auth/logout", (route) => route.abort("internetdisconnected"));
  await logout.click();
  await dialog.getByRole("button", { name: "破棄してログアウト" }).click();
  await expect(page.locator(".settings-field").filter({ has: logout })).toContainText("未送信の変更は破棄済みです");
  await expect(page).toHaveURL(/\/settings\/account$/);
  expect(await sessionCount(userId)).toBe(1);

  await page.unroute("**/api/v1/auth/logout");
  await logout.click();
  await expect(page).toHaveURL(/\/login$/);
  // The queue was cleared first, so leaving did not ask again (beforeunload).
  expect(prompts).toEqual([]);
  expect(await sessionCount(userId)).toBe(0);
  expect(await page.evaluate((owner) => sessionStorage.getItem(`steadum.mutation-queue.v1:${owner}`), userId)).toBeNull();
  expect((await profileOf(userId)).activity_factor).toBeNull();
});
test("a connection that comes back while 「破棄してログアウト」 is asked saves the change, and the question then says so and discards nothing (QA-6)", async ({ page, context }) => {
  const { userId } = await signIn(context);
  // The change cannot be sent while the pages still can (a refused connection to the profile API only), so the
  // user can go from the BMR・TDEE page to the アカウント page with it unsent.
  await page.route("**/api/v1/profile", (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback()));
  await unsentActivityFactor(page, "1.65");
  await toAccount(page);
  await context.setOffline(true);
  await page.unroute("**/api/v1/profile");

  await page.getByRole("button", { name: "ログアウト" }).click();
  const asking = page.getByRole("dialog", { name: "未送信の変更を破棄してログアウトしますか" });
  await expect(asking).toBeVisible();
  await expect(asking.getByRole("button", { name: "破棄してログアウト" })).toBeVisible();
  // The live region is there before its text changes (lessons: live region).
  await expect(asking.getByRole("status")).toHaveText(/未保存の変更は破棄され、元に戻せません/);

  await context.setOffline(false);
  await expect.poll(async () => (await profileOf(userId)).activity_factor).toBe("1.65");
  const saved = page.getByRole("dialog", { name: "未送信だった変更は保存されました" });
  await expect(saved).toBeVisible();
  await expect(saved.getByRole("status")).toHaveText(/ログアウトしても失われる変更はありません/);
  await expect(saved.getByRole("button", { name: "破棄してログアウト" })).toHaveCount(0);

  // Signing out now discards nothing: the saved value stays.
  await page.route("**/api/v1/auth/logout", (route) => route.abort("internetdisconnected"));
  await saved.getByRole("button", { name: "ログアウト", exact: true }).click();
  const field = page.locator(".settings-field").filter({ has: page.getByRole("button", { name: "ログアウト", exact: true }) });
  await expect(field).toContainText("ログアウトできませんでした(通信を確認して再試行してください)。");
  await expect(field).not.toContainText("破棄されています");
  await page.unroute("**/api/v1/auth/logout");
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await sessionCount(userId)).toBe(0);
  expect((await profileOf(userId)).activity_factor).toBe("1.65");
});
test("signing out with nothing unsent still forgets a refused start waiting for its question, so signing in again does not ask it (QA-6)", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await page.goto("/workouts");
  const created = await page.request.post("/api/v1/workout-sessions", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { name: "朝の部" } });
  expect(created.status()).toBe(201);
  await page.reload();
  await page.getByRole("region", { name: "セッションを開始" }).getByRole("button", { name: "空のセッションを開始" }).click();
  const question = page.getByRole("dialog", { name: "進行中のセッションがあります" });
  await expect(question).toBeVisible();
  // Left unanswered (another screen): the refused start stays in this tab's queue.
  await openAccount(page);
  const stored = () => page.evaluate((owner) => sessionStorage.getItem(`steadum.mutation-queue.v1:${owner}`), userId);
  expect(await stored()).toContain("active_session_exists");

  // Not an unsent change: no confirmation, straight to the login screen, and the queue is gone.
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await stored()).toBeNull();

  await signInAgain(context, userId);
  await page.goto("/workouts");
  await expect(page.getByRole("link", { name: "セッションを再開" }).first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(question).toHaveCount(0);
});
