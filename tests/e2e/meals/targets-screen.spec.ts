import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { addDays, headers, insertTargetSet, ownerToday, summary, total } from "./support";

/**
 * The nutrition targets screen (B-022, spec 7.6, 17.2) and the target shown
 * on the meals day screen, against the production build.
 */

const form = (page: Page) => page.getByRole("form", { name: "栄養目標" });
const history = (page: Page) => page.getByRole("list", { name: "栄養目標の履歴" });

async function fillTargets(page: Page, values: { calories: string; proteinG: string; fatG: string; carbG: string }) {
  await form(page).getByLabel("カロリー").fill(values.calories);
  await form(page).getByLabel("たんぱく質").fill(values.proteinG);
  await form(page).getByLabel("脂質").fill(values.fatG);
  await form(page).getByLabel("炭水化物").fill(values.carbG);
}

test.describe("nutrition targets", () => {
  test("field errors next to the inputs; a save starts today and appears in the history and on today's meals", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await page.getByRole("navigation", { name: "食事のセクション" }).getByRole("link", { name: "目標" }).click();
    await expect(page).toHaveURL(/\/meals\/targets$/);
    await expect(page.getByRole("heading", { level: 1, name: "栄養目標" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "設定した目標はまだありません" })).toBeVisible();
    await expect(form(page).getByTestId("current-target")).toHaveText("現在の目標: 未設定");
    const today = await ownerToday(page);
    await expect(form(page)).toContainText("今日(");

    await form(page).getByRole("button", { name: "目標を保存" }).click();
    await expect(form(page).getByText("値を入力してください。")).toHaveCount(4);
    await expect(form(page).getByLabel("カロリー")).toBeFocused();

    await fillTargets(page, { calories: "2200.5", proteinG: "150.25", fatG: "2001", carbG: "260" });
    await form(page).getByRole("button", { name: "目標を保存" }).click();
    await expect(form(page).getByText("整数で入力してください。")).toBeVisible();
    await expect(form(page).getByText("小数は 1 桁までです。")).toBeVisible();
    await expect(form(page).getByText("2000 以下で入力してください。")).toBeVisible();

    await fillTargets(page, { calories: "2200", proteinG: "150.5", fatG: "60", carbG: "260" });
    await form(page).getByRole("button", { name: "目標を保存" }).click();
    await expect(form(page).getByRole("status").first()).toHaveAttribute("data-state", "saved");
    const first = history(page).getByRole("listitem").first();
    await expect(first).toContainText("現在有効");
    await expect(first).toContainText("2,200 kcal・P 150.5 g・F 60 g・C 260 g");
    await expect(first.locator("time")).toHaveAttribute("datetime", today);
    // After saving, the inputs keep the saved values and the form says what is in force (QA-4).
    const current = form(page).getByTestId("current-target");
    await expect(current).toBeVisible();
    await expect(current).toHaveText("現在の目標: 2,200 kcal・P 150.5 g・F 60 g・C 260 g");
    for (const [label, value] of [["カロリー", "2200"], ["たんぱく質", "150.5"], ["脂質", "60"], ["炭水化物", "260"]] as const) {
      await expect(form(page).getByLabel(label)).toHaveValue(value);
    }
    await page.reload();
    await expect(current).toHaveText("現在の目標: 2,200 kcal・P 150.5 g・F 60 g・C 260 g");
    await expect(form(page).getByLabel("カロリー")).toHaveValue("2200");
    await expect(form(page).getByLabel("たんぱく質")).toHaveValue("150.5");

    // Saved again the same day: today's set is replaced (one current set), using the version just returned.
    await form(page).getByLabel("カロリー").fill("2100");
    await form(page).getByRole("button", { name: "目標を保存" }).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(1);
    await expect(history(page).getByRole("listitem").first()).toContainText("2,100 kcal");
    await expect(current).toHaveText("現在の目標: 2,100 kcal・P 150.5 g・F 60 g・C 260 g");
    await expect(form(page).getByLabel("カロリー")).toHaveValue("2100");

    await page.goto("/meals");
    await expect(total(page, "calories")).toContainText("目標 2,100 kcal");
    await expect(total(page, "calories")).toContainText("0%");
    await expect(total(page, "proteinG")).toContainText("目標 150.5 g");
  });

  test("§17.2: after changing the target, a past day still shows the target in force then", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/meals/targets");
    const today = await ownerToday(page);
    await insertTargetSet(userId, addDays(today, -10), { calories: 1800, proteinG: 120, fatG: 50, carbG: 200 });
    await page.reload();
    await expect(history(page).getByRole("listitem").first()).toContainText("1,800 kcal");
    await expect(form(page).getByLabel("カロリー")).toHaveValue("1800");

    await fillTargets(page, { calories: "2400", proteinG: "160", fatG: "70", carbG: "280" });
    await form(page).getByRole("button", { name: "目標を保存" }).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(2);
    await expect(history(page).getByRole("listitem").first()).toContainText("2,400 kcal");
    await expect(history(page).getByRole("listitem").first()).toContainText("現在有効");
    await expect(history(page).getByRole("listitem").nth(1)).not.toContainText("現在有効");

    await page.goto(`/meals/${addDays(today, -3)}`);
    await expect(total(page, "calories")).toContainText("目標 1,800 kcal");
    await expect(total(page, "carbG")).toContainText("目標 200 g");
    await page.goto(`/meals/${today}`);
    await expect(total(page, "calories")).toContainText("目標 2,400 kcal");
    // Before any set: no target, and the way to set one.
    await page.goto(`/meals/${addDays(today, -20)}`);
    await expect(summary(page).getByRole("heading", { name: "この日の栄養目標はありません" })).toBeVisible();
    await expect(total(page, "calories").locator(".ml-macro__target")).toHaveCount(0);
  });

  test("a save conflicting with one made elsewhere today offers both; keeping mine saves it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/targets");
    await fillTargets(page, { calories: "2000", proteinG: "100", fatG: "50", carbG: "250" });
    await form(page).getByRole("button", { name: "目標を保存" }).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(1);

    const elsewhere = await page.request.post("/api/v1/nutrition-targets", { headers: headers(), data: { calories: 2500, proteinG: 100, fatG: 50, carbG: 250, version: 1 } });
    expect(elsewhere.status()).toBe(200);

    await form(page).getByLabel("カロリー").fill("1900");
    await form(page).getByRole("button", { name: "目標を保存" }).click();
    const conflict = form(page).getByRole("group", { name: /栄養目標はほかの操作で更新されました/ });
    await expect(conflict).toContainText("2,500 kcal");
    await expect(conflict).toContainText("1,900 kcal");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(history(page).getByRole("listitem").first()).toContainText("1,900 kcal");
  });

  test("a failed save keeps the input and the retry saves it once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/targets");
    await page.route("**/api/v1/nutrition-targets", (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue()));
    await fillTargets(page, { calories: "2000", proteinG: "100", fatG: "50", carbG: "250" });
    await form(page).getByRole("button", { name: "目標を保存" }).click();
    const status = form(page).getByRole("status").first();
    await expect(status).toHaveAttribute("data-state", "networkError");
    await expect(form(page).getByLabel("カロリー")).toHaveValue("2000");
    await page.unrouteAll();
    await status.getByRole("button", { name: "栄養目標を再試行" }).click();
    await expect(history(page).getByRole("listitem")).toHaveCount(1);
    await expect(history(page).getByRole("listitem").first()).toContainText("2,000 kcal");
  });
});
