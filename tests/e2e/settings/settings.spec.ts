import type { Dialog, Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { E2E_ALLOWED_EMAIL } from "../global-setup";
import { dayIn, dayText } from "../support/day-text";
import { sessionCount, signIn, signInAgain } from "../support/login";

/**
 * Settings (B-007) against the production build: real session, real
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

function groupStatus(page: Page, name: string): Locator {
  return page.locator(".settings-field").filter({ has: page.getByRole("radiogroup", { name }) }).locator(".ui-save-status");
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
  await page.goto("/settings");
  await expect(page.getByLabel("身長(任意)", { exact: true })).toBeVisible();
}

test("a first-time user sees the defaults and the Google account; each field saves and survives a reload", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);

  // No display name is kept (SEC-7): the screen has no field for one.
  await expect(page.getByText("表示名")).toHaveCount(0);
  await expect(page.getByLabel("タイムゾーン", { exact: true })).toHaveValue("Asia/Tokyo");
  await expect(page.getByRole("radio", { name: "日本語" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "未設定" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("身長(任意)", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("活動係数(任意)", { exact: true })).toHaveValue("");
  await expect(page.getByTestId("google-account")).toHaveText(E2E_ALLOWED_EMAIL);

  await page.getByLabel("身長(任意)", { exact: true }).fill("172.5");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(statusOf(page, "身長(任意)")).toHaveAttribute("data-state", "saved");

  await page.getByLabel("生年月日(任意)", { exact: true }).fill("1990-04-01");
  await page.getByLabel("生年月日(任意)", { exact: true }).blur();
  await expect(statusOf(page, "生年月日(任意)")).toHaveAttribute("data-state", "saved");

  await page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "女性" }).click();
  await expect(groupStatus(page, "BMR 計算用の性別")).toHaveAttribute("data-state", "saved");

  await page.getByLabel("活動係数(任意)", { exact: true }).fill("1.55");
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  await expect(statusOf(page, "活動係数(任意)")).toHaveAttribute("data-state", "saved");

  // Four fields saved one after another on one record: none conflicted with another.
  expect(await profileOf(userId)).toMatchObject({
    height_cm: "172.5",
    birth_date: "1990-04-01",
    bmr_sex: "female",
    activity_factor: "1.55",
    version: 5,
  });

  await page.reload();
  await expect(page.getByLabel("身長(任意)", { exact: true })).toHaveValue("172.5");
  await expect(page.getByLabel("生年月日(任意)", { exact: true })).toHaveValue("1990-04-01");
  await expect(page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "女性" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("活動係数(任意)", { exact: true })).toHaveValue("1.55");

  // Clearing an optional value saves null, not a zero.
  await page.getByLabel("身長(任意)", { exact: true }).fill("");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(statusOf(page, "身長(任意)")).toHaveAttribute("data-state", "saved");
  expect((await profileOf(userId)).height_cm).toBeNull();
});

test("two fields edited while offline are both saved once the connection is back", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);
  await page.route("**/api/v1/profile", (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback()));

  await page.getByLabel("活動係数(任意)", { exact: true }).fill("1.45");
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  await expect(statusOf(page, "活動係数(任意)")).toHaveAttribute("data-state", "networkError");
  await page.getByLabel("身長(任意)", { exact: true }).fill("180");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(statusOf(page, "身長(任意)")).toHaveAttribute("data-state", "networkError");
  expect((await profileOf(userId)).version).toBe(1);

  await page.unroute("**/api/v1/profile");
  await page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ }).getByRole("button", { name: "すべて再試行" }).click();
  await expect(statusOf(page, "活動係数(任意)")).toHaveAttribute("data-state", "saved");
  await expect(statusOf(page, "身長(任意)")).toHaveAttribute("data-state", "saved");
  // Both edits were based on version 1; the second rode on the first's new version instead of conflicting.
  expect(await profileOf(userId)).toMatchObject({ activity_factor: "1.45", height_cm: "180.0", version: 3 });
});

test("out-of-range values show a field error next to the input and are not sent", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);

  await page.getByLabel("活動係数(任意)", { exact: true }).fill("2.0");
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  await expect(statusOf(page, "活動係数(任意)")).toHaveAttribute("data-state", "validationError");
  await expect(fieldOf(page, "活動係数(任意)")).toContainText("1.2〜1.9 の範囲で入力してください(小数は 2 桁まで)。");
  await expect(page.getByLabel("活動係数(任意)", { exact: true })).toHaveAttribute("aria-invalid", "true");

  await page.getByLabel("身長(任意)", { exact: true }).fill("300");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(fieldOf(page, "身長(任意)")).toContainText("50〜250 cm の範囲で入力してください(小数は 1 桁まで)。");

  await page.getByLabel("生年月日(任意)", { exact: true }).fill("2999-01-01");
  await page.getByLabel("生年月日(任意)", { exact: true }).blur();
  await expect(fieldOf(page, "生年月日(任意)")).toContainText("今日より後の日付は入力できません");

  expect((await profileOf(userId)).version).toBe(1);
});

test("the language changes the UI at once, is stored in the profile, and is kept after signing in again", async ({ browser, page, context, baseURL }) => {
  const { userId } = await signIn(context);
  await openSettings(page);

  await page.getByRole("radio", { name: "English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
  await expect(page.getByRole("radio", { name: "English" })).toHaveAttribute("aria-checked", "true");
  await expect(page).toHaveURL(/\/settings$/);
  expect((await profileOf(userId)).locale).toBe("en");
  // The cookie copy (for screens without a session) follows the saved profile.
  await expect.poll(async () => (await context.cookies()).find((cookie) => cookie.name === "steadum_locale")?.value).toBe("en");

  // After signing out, the login screen (no profile to read) is in English too.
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

test("signing out ends this device's session and opens the login screen", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);
  expect(await sessionCount(userId)).toBe(1);

  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await sessionCount(userId)).toBe(0);
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/login/);
});

test("signing out with an unsent change asks first, then forgets the change", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);
  await page.route("**/api/v1/profile", (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback()));

  await page.getByLabel("活動係数(任意)", { exact: true }).fill("1.45");
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  await expect(statusOf(page, "活動係数(任意)")).toHaveAttribute("data-state", "networkError");

  const logout = page.getByRole("button", { name: "ログアウト" });
  await logout.click();
  const dialog = page.getByRole("dialog", { name: "未送信の変更を破棄してログアウトしますか" });
  await expect(dialog).toBeVisible();
  // Escape keeps the user signed in with the change still unsent.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(logout).toBeFocused();
  expect(await sessionCount(userId)).toBe(1);
  await expect(page.getByLabel("活動係数(任意)", { exact: true })).toHaveValue("1.45");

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
  await expect(page).toHaveURL(/\/settings$/);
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

test("settings controls are 44px tap targets with a visible focus outline", async ({ page, context }) => {
  await signIn(context);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await openSettings(page);
    const controls = [
      page.getByRole("radio", { name: "English" }),
      page.getByLabel("タイムゾーンを検索"),
      page.getByLabel("タイムゾーン", { exact: true }),
      page.getByLabel("身長(任意)", { exact: true }),
      page.getByLabel("生年月日(任意)", { exact: true }),
      page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "未設定" }),
      page.getByLabel("活動係数(任意)", { exact: true }),
      // B-032: the links from a missing BMR/TDEE input to where it is entered.
      page.getByTestId("metabolism-missing").getByRole("link", { name: "身長を入力する" }),
      page.getByTestId("metabolism-missing").getByRole("link", { name: "体組成(体重)を記録する" }),
      page.getByRole("button", { name: "ログアウト" }),
    ];
    for (const control of controls) {
      const box = await control.boundingBox();
      expect(box!.height, `${await control.evaluate((el) => el.outerHTML.slice(0, 60))} at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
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
    expect(overflow, `sideways scroll at ${viewport.width}px`).toBeLessThanOrEqual(0);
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

test("a connection that comes back while 「破棄してログアウト」 is asked saves the change, and the question then says so and discards nothing (QA-6)", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);
  await context.setOffline(true);
  await page.getByLabel("活動係数(任意)", { exact: true }).fill("1.65");
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  await expect(statusOf(page, "活動係数(任意)")).toHaveAttribute("data-state", "networkError");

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
  await openSettings(page);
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
