import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { expectTapTargets, openSettingsPage, ownerToday, patchProfile, putBodyRecord } from "./settings-e2e";

/**
 * Settings' BMR・TDEE page (B-007, B-032, DESIGN-6; spec 10, 15, 17.3) against the production build: real
 * session, real `/api/v1/profile`, this run's database. The result card comes first, the four inputs under it.
 * Each test signs in as its own user.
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

const section = (page: Page) => page.getByTestId("metabolism-section");
const missing = (page: Page) => page.getByTestId("metabolism-missing");

/** A birth date that makes the owner exactly 30 on `today` (1 January, so the birthday has passed). */
const thirtyOn = (today: string) => `${Number(today.slice(0, 4)) - 30}-01-01`;

/** Client-side navigation through the visible main navigation (the sidebar or the bottom bar). */
const navTo = (page: Page, href: string) => page.locator(`nav a[href="${href}"]:visible`).first().click();

async function openSettings(page: Page) {
  await openSettingsPage(page, "metabolism");
  await expect(page.getByLabel("身長(任意)", { exact: true })).toBeVisible();
}

/** The notes of the result card, there in every state (spec 10, 15). */
async function expectNotes(page: Page) {
  await expect(section(page)).toContainText("栄養目標には自動で反映しません");
  await expect(section(page)).toContainText("BMR・TDEE は参考値です(診断・治療・助言に代わりません)。");
}

test("a first-time user sees the four inputs empty and nothing calculated; each saves and survives a reload", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);

  await expect(section(page).getByTestId("metabolism-bmr")).toHaveCount(0);
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveCount(0);
  await expect(page.getByLabel("生年月日(任意)", { exact: true })).toHaveValue("");
  await expect(page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "未設定" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("身長(任意)", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("活動係数(任意)", { exact: true })).toHaveValue("");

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
test("without the required inputs the heading names what is missing, and the values appear once all are set", async ({ page, context }) => {
  await signIn(context);
  const today = await ownerToday(page);
  await openSettings(page);

  // The page's order: the result card, then the 身体情報 card with the four inputs.
  const order = await page.locator("#main .ui-card").evaluateAll((cards) => cards.map((card) => (card.getAttribute("data-testid") ?? card.querySelector(".ui-card__title")?.textContent) || ""));
  expect(order).toEqual(["metabolism-section", "身体情報"]);
  await expect(missing(page).getByRole("heading")).toHaveText("あと 身長・生年月日・BMR 計算用の性別・活動係数・体重 で計算できます");
  await expect(missing(page)).toBeVisible();
  // One way out, for the one input on another screen; the others are the fields right under the card.
  await expect(section(page).getByRole("link")).toHaveText(["体重を記録"]);
  await expect(section(page).getByRole("link", { name: "体重を記録" })).toHaveAttribute("href", "/progress/body");
  await expect(page.locator('#main a[href^="#"]')).toHaveCount(0);
  await expectNotes(page);

  // Each field saved updates the heading without a reload.
  await page.getByLabel("身長(任意)", { exact: true }).fill("175");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(missing(page).getByRole("heading")).toHaveText("あと 生年月日・BMR 計算用の性別・活動係数・体重 で計算できます");
  await page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "男性" }).click();
  await expect(missing(page).getByRole("heading")).toHaveText("あと 生年月日・活動係数・体重 で計算できます");
  await page.getByLabel("生年月日(任意)", { exact: true }).fill(thirtyOn(today));
  await page.getByLabel("生年月日(任意)", { exact: true }).blur();
  await expect(missing(page).getByRole("heading")).toHaveText("あと 活動係数・体重 で計算できます");

  // Still no BMR: the weight is missing, and it is recorded elsewhere.
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveCount(0);
  await section(page).getByRole("link", { name: "体重を記録" }).click();
  await expect(page).toHaveURL(/\/progress\/body$/);
  await page.getByTestId("body-record-form").getByLabel("体重").fill("70");
  await page.getByTestId("body-record-form").getByRole("button", { name: "記録する" }).click();
  await expect(page.getByTestId(`body-record-${today}`)).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/metabolism$/);
  // 10×70 + 6.25×175 − 5×30 + 5 = 1648.75 → 1,649. No activity factor yet: BMR only.
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,649 kcal/日");
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveCount(0);
  await expect(missing(page).getByRole("heading")).toHaveText("あと 活動係数 で TDEE を計算できます");
  await expect(section(page).getByRole("link")).toHaveCount(0);
  await expect(section(page).getByTestId("metabolism-basis")).toHaveText(new RegExp(`^体重 70 kg\\(\\d{4}/\\d{2}/\\d{2} の記録\\)・30 歳で計算$`));
  await expectNotes(page);

  await page.getByLabel("活動係数(任意)", { exact: true }).fill("1.55");
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  // 1648.75 × 1.55 = 2555.5625 → 2,556
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveText("2,556 kcal/日");
  await expect(missing(page)).toHaveCount(0);
  await expect(section(page).getByTestId("metabolism-announce")).toHaveText("BMR 1,649 kcal/日・TDEE 2,556 kcal/日");
  await expectNotes(page);

  // Clearing one again (height) hides both values and names it.
  await page.getByLabel("身長(任意)", { exact: true }).fill("");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(missing(page).getByRole("heading")).toHaveText("あと 身長 で計算できます");
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveCount(0);
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveCount(0);
});

test.describe("under reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("a figure the user's save changes is drawn anew with nothing animating", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    await patchProfile(page, { heightCm: 175, birthDate: thirtyOn(today), bmrSex: "male", activityFactor: 1.2 });
    expect((await putBodyRecord(page, today, { weightKg: 70, bodyFatPercent: null, version: null })).status()).toBe(201);
    await openSettings(page);
    await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,649 kcal/日");
    await expect(section(page).getByTestId("metabolism-bmr").locator(".ui-figure")).not.toHaveAttribute("data-changed", "");
    await page.getByLabel("身長(任意)", { exact: true }).fill("180");
    await page.getByLabel("身長(任意)", { exact: true }).blur();
    // 1648.75 + 31.25 = 1680
    await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,680 kcal/日");
    await expect(section(page).getByTestId("metabolism-bmr").locator(".ui-figure")).toHaveAttribute("data-changed", "");
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
});

test("the sex hint is the group's description, read but not drawn", async ({ page, context }) => {
  await signIn(context);
  await openSettings(page);
  const group = page.getByRole("radiogroup", { name: "BMR 計算用の性別" });
  await expect(group).toHaveAccessibleDescription("BMR の計算式の選択だけに使います");
  await expect(page.getByText("BMR の計算式の選択だけに使います")).toBeHidden();
  await expect(page.locator("#main")).not.toContainText("BMR・TDEE の計算に使います");
});

test("the BMR・TDEE controls are 44px tap targets with a visible focus outline", async ({ page, context }) => {
  await signIn(context);
  for (const viewport of [
    { width: 320, height: 700 },
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await openSettings(page);
    await expectTapTargets(
      page,
      [
        page.getByLabel("身長(任意)", { exact: true }),
        page.getByLabel("生年月日(任意)", { exact: true }),
        page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "未設定" }),
        page.getByLabel("活動係数(任意)", { exact: true }),
        section(page).getByRole("link", { name: "体重を記録" }),
        page.getByRole("link", { name: "設定へ戻る" }),
      ],
      viewport.width,
    );
  }
});

test("correcting the latest 体組成 record changes BMR and TDEE (client navigation, no reload)", async ({ page }) => {
  await signIn(page.context());
  const today = await ownerToday(page);
  await patchProfile(page, { heightCm: 175, birthDate: thirtyOn(today), bmrSex: "female", activityFactor: 1.2 });
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  expect((await putBodyRecord(page, yesterday, { weightKg: 58, bodyFatPercent: null, version: null })).status()).toBe(201);
  expect((await putBodyRecord(page, today, { weightKg: 60, bodyFatPercent: null, version: null })).status()).toBe(201);

  await openSettings(page);
  // 600 + 1093.75 − 150 − 161 = 1382.75 → 1,383; × 1.2 = 1659.3 → 1,659
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,383 kcal/日");
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveText("1,659 kcal/日");

  await navTo(page, "/progress");
  await page.getByRole("link", { name: "体組成を記録" }).click();
  const row = page.getByTestId(`body-record-${today}`);
  await row.getByRole("button", { name: /の記録を訂正$/ }).click();
  const edit = page.getByRole("dialog", { name: /の記録を訂正$/ });
  await edit.getByLabel("体重").fill("62.5");
  await edit.getByRole("button", { name: "訂正を保存" }).click();
  await expect(edit).toBeHidden();
  await expect(row).toContainText("62.5");

  await navTo(page, "/settings");
  await page.getByRole("link", { name: /^BMR・TDEE/ }).click();
  // +2.5 kg → +25 kcal: 1407.75 → 1,408; × 1.2 = 1689.3 → 1,689
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,408 kcal/日");
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveText("1,689 kcal/日");
  await expect(section(page).getByTestId("metabolism-basis")).toContainText("体重 62.5 kg");
  await expect(section(page).getByTestId("metabolism-basis")).toContainText("・30 歳で計算");

  // Deleting it falls back to the record before it (yesterday, 58 kg).
  await navTo(page, "/progress");
  await page.getByRole("link", { name: "体組成を記録" }).click();
  await row.getByRole("button", { name: /の記録を削除$/ }).click();
  await page.getByRole("dialog", { name: /の記録を削除しますか/ }).getByRole("button", { name: "削除する" }).click();
  await expect(row).toHaveCount(0);
  await navTo(page, "/settings");
  await page.getByRole("link", { name: /^BMR・TDEE/ }).click();
  // 580 + 1093.75 − 150 − 161 = 1362.75 → 1,363; × 1.2 = 1635.3 → 1,635
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,363 kcal/日");
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveText("1,635 kcal/日");
  await expect(section(page).getByTestId("metabolism-basis")).toContainText("体重 58 kg");
});

test.describe("spacing (DESIGN-6)", () => {
  /** The vertical distance from the bottom of `upper` to the top of `lower`. */
  async function gap(upper: Locator, lower: Locator): Promise<number> {
    const [a, b] = [(await upper.boundingBox())!, (await lower.boundingBox())!];
    return Math.round(b.y - (a.y + a.height));
  }

  for (const locale of ["ja", "en"] as const) {
    test(`at 320px (${locale}) every missing input is named on one line`, async ({ page, context }) => {
      await page.setViewportSize({ width: 320, height: 700 });
      await signIn(context);
      if (locale === "en") await patchProfile(page, { locale: "en" });
      await page.goto("/settings/metabolism");
      const items = page.getByTestId("metabolism-missing").locator(".settings-metabolism__item");
      await expect(items).toHaveCount(5);
      const lines = await items.evaluateAll((list) => list.map((item) => [item.textContent, item.getClientRects().length]));
      expect(lines.filter(([, rects]) => rects !== 1)).toEqual([]);
    });
  }

  test("the basis line sits 12px under the tiles, and the first input 16px under the 身体情報 title", async ({ page, context }) => {
    await signIn(context);
    await patchProfile(page, { heightCm: 172, birthDate: "1992-04-01", bmrSex: "male", activityFactor: 1.55 });
    expect((await putBodyRecord(page, await ownerToday(page), { weightKg: 70, bodyFatPercent: null, version: null })).status()).toBe(201);
    for (const viewport of [
      { width: 320, height: 700 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/settings/metabolism");
      const figures = section(page).locator(".settings-metabolism__figures");
      await expect(page.getByTestId("metabolism-tdee")).toBeVisible();
      expect(await gap(figures, page.getByTestId("metabolism-basis")), `${viewport.width}px`).toBe(12);
      const body = page.getByRole("region", { name: "身体情報" });
      expect(await gap(body.getByRole("heading", { name: "身体情報" }), body.locator(".settings-field").first()), `${viewport.width}px`).toBe(16);
    }
  });
});
