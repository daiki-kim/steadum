import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * BMR / TDEE reference values (B-032, spec 10, 15, 17.3) on Settings against the production
 * build with a real session. Every test signs in as its own user.
 */

const origin = () => ({ Origin: process.env.E2E_BASE_URL! });
const section = (page: Page) => page.getByTestId("metabolism-section");
const missing = (page: Page) => page.getByTestId("metabolism-missing");

async function todayOf(page: Page): Promise<string> {
  const res = await page.request.get("/api/v1/body-records?limit=1");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { today: string }).today;
}

const putRecord = (page: Page, date: string, body: { weightKg: number; bodyFatPercent: number | null; version: number | null }) =>
  page.request.put(`/api/v1/body-records/${date}`, { data: body, headers: { "Idempotency-Key": randomUUID(), ...origin() } });

async function patchProfile(page: Page, body: Record<string, unknown>) {
  const current = await page.request.get("/api/v1/profile");
  const { version } = (await current.json()) as { version: number };
  const res = await page.request.patch("/api/v1/profile", { data: { ...body, version }, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
  expect(res.status()).toBe(200);
}

/** A birth date that makes the owner exactly 30 on `today` (1 January, so the birthday has passed). */
const thirtyOn = (today: string) => `${Number(today.slice(0, 4)) - 30}-01-01`;

/** Client-side navigation through the visible main navigation (the sidebar or the bottom bar). */
const navTo = (page: Page, href: string) => page.locator(`nav a[href="${href}"]:visible`).first().click();

test("without the required inputs nothing is calculated; each missing item leads to its input, and the values appear once all are set", async ({ page }) => {
  await signIn(page.context());
  const today = await todayOf(page);
  await page.goto("/settings");

  await expect(missing(page)).toBeVisible();
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveCount(0);
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveCount(0);
  await expect(missing(page).getByRole("link")).toHaveText(["身長を入力する", "生年月日を入力する", "BMR 計算用の性別を選ぶ", "活動係数を入力する", "体組成(体重)を記録する"]);
  await expect(section(page)).toContainText("栄養目標には自動で反映しません");
  await expect(section(page)).toContainText("医療診断・治療・専門家の助言の代わりではありません");

  // Each link puts focus on the input it names.
  await missing(page).getByRole("link", { name: "身長を入力する" }).click();
  await expect(page.getByLabel("身長(任意)", { exact: true })).toBeFocused();
  await page.getByLabel("身長(任意)", { exact: true }).fill("175");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(missing(page).getByRole("link", { name: "身長を入力する" })).toHaveCount(0);

  await missing(page).getByRole("link", { name: "BMR 計算用の性別を選ぶ" }).click();
  await expect(page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "未設定" })).toBeFocused();
  await page.getByRole("radiogroup", { name: "BMR 計算用の性別" }).getByRole("radio", { name: "男性" }).click();
  await expect(missing(page).getByRole("link", { name: "BMR 計算用の性別を選ぶ" })).toHaveCount(0);

  await missing(page).getByRole("link", { name: "生年月日を入力する" }).click();
  await expect(page.getByLabel("生年月日(任意)", { exact: true })).toBeFocused();
  await page.getByLabel("生年月日(任意)", { exact: true }).fill(thirtyOn(today));
  await page.getByLabel("生年月日(任意)", { exact: true }).blur();
  await expect(missing(page).getByRole("link", { name: "生年月日を入力する" })).toHaveCount(0);

  // Still no BMR: the weight is missing, and it is recorded elsewhere.
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveCount(0);
  await missing(page).getByRole("link", { name: "体組成(体重)を記録する" }).click();
  await expect(page).toHaveURL(/\/progress\/body$/);
  await page.getByTestId("body-record-form").getByLabel("体重").fill("70");
  await page.getByTestId("body-record-form").getByRole("button", { name: "記録する" }).click();
  await expect(page.getByTestId(`body-record-${today}`)).toBeVisible();

  await navTo(page, "/settings");
  // 10×70 + 6.25×175 − 5×30 + 5 = 1648.75 → 1,649. No activity factor yet: BMR only.
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,649 kcal/日");
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveCount(0);
  await expect(missing(page).getByRole("link")).toHaveText(["活動係数を入力する"]);

  await missing(page).getByRole("link", { name: "活動係数を入力する" }).click();
  await expect(page.getByLabel("活動係数(任意)", { exact: true })).toBeFocused();
  await page.getByLabel("活動係数(任意)", { exact: true }).fill("1.55");
  await page.getByLabel("活動係数(任意)", { exact: true }).blur();
  // 1648.75 × 1.55 = 2555.5625 → 2,556
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveText("2,556 kcal/日");
  await expect(missing(page)).toHaveCount(0);
  await expect(section(page).getByTestId("metabolism-basis")).toContainText("体重 70 kg");
  await expect(section(page).getByTestId("metabolism-basis")).toContainText("30 歳・男性・活動係数 1.55");

  // Clearing one again (height) hides both values and names it.
  await page.getByLabel("身長(任意)", { exact: true }).fill("");
  await page.getByLabel("身長(任意)", { exact: true }).blur();
  await expect(missing(page).getByRole("link")).toHaveText(["身長を入力する"]);
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveCount(0);
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveCount(0);
});

test("correcting the latest 体組成 record changes BMR and TDEE (client navigation, no reload)", async ({ page }) => {
  await signIn(page.context());
  const today = await todayOf(page);
  await patchProfile(page, { heightCm: 175, birthDate: thirtyOn(today), bmrSex: "female", activityFactor: 1.2 });
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  expect((await putRecord(page, yesterday, { weightKg: 58, bodyFatPercent: null, version: null })).status()).toBe(201);
  expect((await putRecord(page, today, { weightKg: 60, bodyFatPercent: null, version: null })).status()).toBe(201);

  await page.goto("/settings");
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
  // +2.5 kg → +25 kcal: 1407.75 → 1,408; × 1.2 = 1689.3 → 1,689
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,408 kcal/日");
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveText("1,689 kcal/日");
  await expect(section(page).getByTestId("metabolism-basis")).toContainText("体重 62.5 kg");

  // Deleting it falls back to the record before it (yesterday, 58 kg).
  await navTo(page, "/progress");
  await page.getByRole("link", { name: "体組成を記録" }).click();
  await row.getByRole("button", { name: /の記録を削除$/ }).click();
  await page.getByRole("dialog", { name: /の記録を削除しますか/ }).getByRole("button", { name: "削除する" }).click();
  await expect(row).toHaveCount(0);
  await navTo(page, "/settings");
  // 580 + 1093.75 − 150 − 161 = 1362.75 → 1,363; × 1.2 = 1635.3 → 1,635
  await expect(section(page).getByTestId("metabolism-bmr")).toHaveText("1,363 kcal/日");
  await expect(section(page).getByTestId("metabolism-tdee")).toHaveText("1,635 kcal/日");
  await expect(section(page).getByTestId("metabolism-basis")).toContainText("体重 58 kg");
});
