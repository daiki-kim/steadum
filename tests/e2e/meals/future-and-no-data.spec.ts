import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { addDays, clearEntryNutrients, entryRow, foodId, headers, logFood, meal, ownerToday, readDay, setTimeZone, total } from "./support";

/**
 * GAP-5 (spec 7.2, 7.4): records a time zone change left on a future day, and
 * totals no entry of the day has. Each test signs in as its own user.
 */

const dayNav = (page: Page) => page.getByRole("navigation", { name: "日付の移動" });
const editDialog = (page: Page) => page.getByRole("dialog", { name: "記録を訂正" });

test.describe("records on a day a time zone change made the future (spec 7.4, B-021)", () => {
  test("are shown with why, can be corrected (same day) and deleted; nothing new is added and moving to a later day is refused", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    // UTC+14 → UTC-11: 25 hours apart, so the day logged on is always after the new today, whatever the clock.
    await setTimeZone(page, "Pacific/Kiritimati");
    const logged = await ownerToday(page);
    await logFood(page, { name: "サラダチキン(プレーン)", localDate: logged, meal: "breakfast", quantity: 110 });
    await logFood(page, { name: "ごはん(精白米)", localDate: logged, meal: "lunch", quantity: 150 });
    await setTimeZone(page, "Pacific/Pago_Pago");
    const today = await ownerToday(page);
    expect(today < logged).toBe(true);

    await page.goto(`/meals/${logged}`);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", logged);
    await expect(page.getByRole("note").filter({ hasText: "タイムゾーンの変更で未来になった日です" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "未来の日付には記録できません" })).toHaveCount(0);
    await expect(entryRow(page, "朝食", "サラダチキン(プレーン)")).toContainText("110 g");
    await expect(entryRow(page, "昼食", "ごはん(精白米)")).toContainText("150 g");
    // The day's totals are shown for those records.
    await expect(page.getByRole("region", { name: "1日の合計" })).toBeVisible();
    await expect(total(page, "calories")).toBeVisible();
    // No new record on this day: no add buttons, no next day.
    await expect(page.getByRole("button", { name: /に追加$|食品を追加|メニューから追加/ })).toHaveCount(0);
    await expect(dayNav(page).getByRole("button", { name: "次の日" })).toBeDisabled();
    // The server still refuses a new record there (B-021).
    const refused = await page.request.post("/api/v1/food-entries", { headers: headers(), data: { foodId: await foodId(page, "ごはん(精白米)"), localDate: logged, meal: "snack", quantity: 10 } });
    expect(refused.status()).toBe(422);
    expect((await refused.json()).error.code).toBe("future_date");

    // A correction keeping the day is accepted.
    const row = entryRow(page, "朝食", "サラダチキン(プレーン)");
    await row.getByRole("button", { name: "サラダチキン(プレーン)を訂正" }).click();
    const dialog = editDialog(page);
    await expect(dialog.getByLabel("日付")).toHaveValue(logged);
    // The picker allows up to the record's own (future) day, not later.
    await expect(dialog.getByLabel("日付")).toHaveAttribute("max", logged);
    // Moving it to a still later day is refused next to the input.
    await dialog.getByLabel("日付").fill(addDays(logged, 1));
    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await expect(dialog.getByText("未来の日付にはできません。")).toBeVisible();
    await dialog.getByLabel("日付").fill(logged);
    await dialog.getByRole("radio", { name: "夕食" }).click();
    await dialog.getByLabel("摂取量").fill("55");
    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(entryRow(page, "夕食", "サラダチキン(プレーン)")).toBeVisible();
    await expect(entryRow(page, "夕食", "サラダチキン(プレーン)")).toContainText("55 g");
    await expect(meal(page, "朝食")).toContainText("記録なし");
    const after = await readDay(page, logged);
    expect(after.meals.find((m) => m.meal === "dinner")!.entries[0]).toMatchObject({ quantity: 55, localDate: logged });

    // Deleting works too; with nothing left, the day is the plain future day again.
    for (const [mealName, name] of [["昼食", "ごはん(精白米)"], ["夕食", "サラダチキン(プレーン)"]] as const) {
      await entryRow(page, mealName, name).getByRole("button", { name: `${name}を削除` }).click();
      await page.getByRole("dialog", { name: `「${name}」を削除しますか` }).getByRole("button", { name: "削除する" }).click();
      await expect(page.getByRole("region", { name: "通知" })).toContainText(`「${name}」を削除しました`);
    }
    await expect(page.getByRole("heading", { name: "未来の日付には記録できません" })).toBeVisible();
    expect((await readDay(page, logged)).meals.every((m) => m.entries.length === 0)).toBe(true);
  });

  test("the time zone changed on the settings screen has the same effect", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await setTimeZone(page, "Pacific/Kiritimati");
    const logged = await ownerToday(page);
    await logFood(page, { name: "ごはん(精白米)", localDate: logged, meal: "lunch", quantity: 150 });
    // On the settings screen: search, choose, confirm by leaving the select (settings screen).
    await page.goto("/settings/locale");
    await page.getByLabel("タイムゾーンを検索").fill("pago");
    const select = page.getByLabel("タイムゾーン", { exact: true });
    await select.focus();
    await select.selectOption("Pacific/Pago_Pago");
    await select.blur();
    await expect.poll(() => ownerToday(page)).not.toBe(logged);
    await page.goto(`/meals/${logged}`);
    await expect(page.getByRole("note").filter({ hasText: "タイムゾーンの変更で未来になった日です" })).toBeVisible();
    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("100");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await expect(editDialog(page)).toHaveCount(0);
    await expect(row).toContainText("100 g");
    await expect(row.locator(".ui-list-row__aside")).toHaveText("156 kcal");
  });
});

test.describe("a total no entry of the day has (spec 7.2, 7.7)", () => {
  test("is 「データなし」 with no bar and no percent, while a partly known one keeps its share and 判明分のみ", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const today = await ownerToday(page);
    const saved = await page.request.post("/api/v1/nutrition-targets", { headers: headers(), data: { calories: 2000, proteinPct: 20, fatPct: 30, carbPct: 50, version: null } });
    expect(saved.status()).toBe(201);
    const rice = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    const chicken = await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "lunch", quantity: 100 });
    // Calories: no entry has it. Carbs: only the chicken lacks it.
    await clearEntryNutrients(rice.id, ["calories"]);
    await clearEntryNutrients(chicken.id, ["calories", "carb_g"]);
    await page.reload();

    const calories = total(page, "calories");
    await expect(calories.locator(".ml-total")).toHaveText("データなし");
    await expect(calories.locator(".ml-nodata")).toBeVisible();
    await expect(calories).toContainText("目標 2,000 kcal");
    await expect(calories).not.toContainText("%");
    await expect(calories.locator(".ml-bar")).toHaveCount(0);

    const carbs = total(page, "carbG");
    await expect(carbs).toContainText("判明分のみ");
    await expect(carbs).toContainText("目標 250 g · 22%");
    await expect(carbs.locator(".ml-bar__fill")).toHaveAttribute("style", /width: 22%/);
    // Protein: 3.8 + 23.8 = 27.6 g of 100 g.
    await expect(total(page, "proteinG")).toContainText("28%");
    await expect(total(page, "proteinG").locator(".ml-bar__fill")).toHaveAttribute("style", /width: 28%/);

    // The lunch subtotal says the same.
    await expect(meal(page, "昼食").locator('.ml-meal__totals [data-nutrient="calories"]')).toContainText("データなし");

    // The today screen shows the same summary (B-042).
    await page.goto("/");
    const todayCalories = page.locator('.ml-macro[data-nutrient="calories"]');
    await expect(todayCalories.locator(".ml-total")).toHaveText("データなし");
    await expect(todayCalories.locator(".ml-nodata")).toBeVisible();
    await expect(todayCalories.locator(".ml-bar")).toHaveCount(0);
    await expect(todayCalories).not.toContainText("%");
  });
});

test.describe("a future day that cannot be read (spec 13)", () => {
  test("shows unavailable with a retry, not the future-day message, and the retry reads the day", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const tomorrow = addDays(await ownerToday(page), 1);
    await page.route("**/api/v1/food-days/*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Internal error." } }) }));
    await page.goto(`/meals/${tomorrow}`);
    const unavailable = page.getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(unavailable).toBeVisible();
    await expect(page.getByRole("heading", { name: "未来の日付には記録できません" })).toHaveCount(0);
    await page.unrouteAll();
    await unavailable.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByRole("heading", { name: "未来の日付には記録できません" })).toBeVisible();
    await expect(unavailable).toHaveCount(0);
  });
});
