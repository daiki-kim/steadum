import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { expectOpaqueFloatingBar, expectPhraseBreaks } from "../support/floating-bar";
import { signIn } from "../support/login";
import { addDays, entryRow, headers, insertTargetSet, logFood, meal, nutrient, ownerToday, patchEntry, readDay, summary, total } from "./support";

/**
 * The meals day screen (B-022, spec 7.3–7.7, 15, 17.2) against the production
 * build, a real session and this run's database. Each test signs in as its
 * own user, so the day's records are its own.
 */

const mainNav = (page: Page) => page.getByRole("navigation", { name: "メインナビゲーション" });
const dayNav = (page: Page) => page.getByRole("navigation", { name: "日付の移動" });
const addDialog = (page: Page) => page.getByRole("dialog", { name: "食品を追加" });
const editDialog = (page: Page) => page.getByRole("dialog", { name: "記録を訂正" });

async function pickFood(dialog: Locator, search: string, name: string) {
  await dialog.getByLabel("食品を検索").fill(search);
  await dialog.getByRole("button", { name: `${name}を選ぶ` }).click();
}

async function expectTapTarget(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "rendered").not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

test.describe("day and navigation", () => {
  test("/meals is today; previous/next change the URL, reload/back/forward keep the day, and there is no way past today", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const today = await ownerToday(page);
    const yesterday = addDays(today, -1);
    await expect(page.getByRole("heading", { level: 1, name: "食事" })).toBeVisible();
    await expect(mainNav(page).getByRole("link", { name: "食事" })).toHaveAttribute("aria-current", "page");
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", today);
    await expect(dayNav(page)).toContainText("今日");
    await expect(dayNav(page).getByRole("button", { name: "次の日" })).toBeDisabled();
    await expect(dayNav(page).getByRole("link", { name: /^次の日/ })).toHaveCount(0);

    await dayNav(page).getByRole("link", { name: /^前の日/ }).click();
    await expect(page).toHaveURL(new RegExp(`/meals/${yesterday}$`));
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", yesterday);
    await page.reload();
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", yesterday);

    await page.goBack();
    await expect(page).toHaveURL(/\/meals$/);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", today);
    await page.goForward();
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", yesterday);

    await dayNav(page).getByRole("link", { name: /^次の日/ }).click();
    await expect(page).toHaveURL(new RegExp(`/meals/${today}$`));
    await expect(dayNav(page).getByRole("button", { name: "次の日" })).toBeDisabled();

    // A future day in the URL: no records can be added; a way back to today.
    await page.goto(`/meals/${addDays(today, 1)}`);
    await expect(page.getByRole("heading", { name: "未来の日付には記録できません" })).toBeVisible();
    await expect(page.getByRole("button", { name: /追加/ })).toHaveCount(0);
    await page.getByRole("link", { name: "今日の食事へ" }).click();
    await expect(page).toHaveURL(/\/meals$/);

    // A malformed date is not found.
    const response = await page.goto("/meals/2026-02-30");
    expect(response?.status()).toBe(404);
  });

  test("an empty day: every meal says it is empty, no target leads to setting one, and the disclaimer is shown", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    for (const name of ["朝食", "昼食", "夕食", "間食"]) {
      await expect(meal(page, name)).toContainText("記録なし");
      await expect(meal(page, name).getByRole("button", { name: `${name}に追加` })).toBeVisible();
    }
    await expect(summary(page)).toContainText("この日の栄養目標はありません");
    // Said once (FIX-33): the totals carry no per-tile 「目標未設定」 under it.
    await expect(total(page, "calories").locator(".ml-macro__value")).toBeVisible();
    await expect(summary(page).getByText("目標未設定")).toHaveCount(0);
    await expect(page.getByRole("note").filter({ hasText: "診断・治療・助言に代わらず" })).toBeVisible();
    await expect(page.getByRole("note").filter({ hasText: "完全性" })).toBeVisible();
    await summary(page).getByRole("link", { name: "目標を設定する" }).click();
    await expect(page).toHaveURL(/\/meals\/targets$/);
  });

  test("shows loading, then unavailable with a retry that loads the day", async ({ page, context }) => {
    await signIn(context);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/food-days/*", async (route) => {
      await held;
      await route.abort("internetdisconnected");
    });
    await page.goto("/meals");
    await expect(page.getByRole("status").filter({ hasText: "読み込み中" })).toBeVisible();
    release();
    const unavailable = page.getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(unavailable).toBeVisible();
    await page.unrouteAll();
    await unavailable.getByRole("button", { name: "再試行" }).click();
    await expect(meal(page, "朝食")).toBeVisible();
  });
});

test.describe("adding", () => {
  test("the dialog takes focus and Escape returns it; a candidate then g/ml scales all seven nutrients; the record and the day's totals follow", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const open = meal(page, "朝食").getByRole("button", { name: "朝食に追加" });
    await open.click();
    const dialog = addDialog(page);
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();

    await open.click();
    await expect(dialog.getByRole("radio", { name: "朝食" })).toHaveAttribute("aria-checked", "true");
    await pickFood(dialog, "サラダチキン", "サラダチキン(プレーン)");
    await dialog.getByRole("button", { name: /1袋/ }).click();
    await expect(dialog.getByLabel("摂取量")).toHaveValue("110");
    const preview = dialog.locator(".fd-preview");
    await expect(nutrient(preview, "カロリー")).toHaveText("116 kcal");
    await expect(nutrient(preview, "たんぱく質")).toHaveText("26.2 g");

    // §17.2: changing the g/ml scales the seven nutrients; missing ones stay "No data".
    await dialog.getByLabel("摂取量").fill("220");
    await expect(nutrient(preview, "カロリー")).toHaveText("231 kcal");
    await expect(nutrient(preview, "たんぱく質")).toHaveText("52.4 g");
    await expect(nutrient(preview, "脂質")).toHaveText("2.6 g");
    await expect(nutrient(preview, "炭水化物")).toHaveText("0.7 g");
    await expect(nutrient(preview, "糖質")).toHaveText("データなし");
    await expect(nutrient(preview, "食物繊維")).toHaveText("データなし");
    await expect(nutrient(preview, "塩分")).toHaveText("2.6 g");

    await dialog.getByRole("button", { name: "朝食に記録する" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("region", { name: "通知" })).toContainText("「サラダチキン(プレーン)」を朝食に記録しました");
    const row = entryRow(page, "朝食", "サラダチキン(プレーン)");
    await expect(row).toContainText("220 g");
    await expect(row.locator(".ui-list-row__aside")).toHaveText("231 kcal");

    // §17.2: a value no food has is "No data", never 0 (sugar and fiber of the chicken).
    await expect(total(page, "calories")).toContainText("231 kcal");
    await expect(total(page, "sugarG").locator(".ml-total")).toHaveText("データなし");
    await expect(total(page, "fiberG").locator(".ml-total")).toHaveText("データなし");
    await expect(total(page, "sugarG")).not.toContainText("0");

    // Rice (sugar known) to lunch: sugar is the known part only, and says so.
    await meal(page, "昼食").getByRole("button", { name: "昼食に追加" }).click();
    await pickFood(dialog, "ごはん", "ごはん(精白米)");
    await dialog.getByRole("button", { name: /茶碗1杯/ }).click();
    await dialog.getByLabel("摂取量").press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(entryRow(page, "昼食", "ごはん(精白米)")).toContainText("150 g");
    await expect(total(page, "calories")).toContainText("465 kcal");
    await expect(total(page, "calories")).not.toContainText("判明分のみ");
    await expect(total(page, "sugarG")).toContainText("53.4 g");
    await expect(total(page, "sugarG")).toContainText("判明分のみ");
    await expect(total(page, "fiberG")).toContainText("2.3 g");
    await expect(total(page, "fiberG")).toContainText("判明分のみ");
    await expect(meal(page, "朝食").locator(".ml-meal__totals")).toContainText("231 kcal");

    // The entry's seven nutrients on demand, missing ones as "No data".
    const breakfastRow = entryRow(page, "朝食", "サラダチキン(プレーン)");
    await breakfastRow.getByText("栄養値の詳細").click();
    await expect(nutrient(breakfastRow, "糖質")).toHaveText("データなし");
    await expect(nutrient(breakfastRow, "塩分")).toHaveText("2.6 g");
  });

  test("in one dialog: a failed add, the same input confirmed again (resent, not doubled), then another food — both are saved once after reconnecting", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const dialog = addDialog(page);
    await meal(page, "夕食").getByRole("button", { name: "夕食に追加" }).click();
    for (const [search, name] of [["ごはん", "ごはん(精白米)"], ["サラダチキン", "サラダチキン(プレーン)"]] as const) {
      // Wait for this search's own response (the unfiltered list also shows the food), so it is cached for offline.
      const searched = page.waitForResponse((response) => decodeURIComponent(response.url()).includes(`/api/v1/foods?q=${search}`));
      await dialog.getByLabel("食品を検索").fill(search);
      await searched;
      await expect(dialog.getByRole("button", { name: `${name}を選ぶ` })).toBeVisible();
    }
    await dialog.getByRole("button", { name: "サラダチキン(プレーン)を選ぶ" }).click();
    await dialog.getByLabel("摂取量").fill("100");
    await context.setOffline(true);
    await dialog.getByRole("button", { name: "夕食に記録する" }).click();
    await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await expect(dialog).toContainText("同じ内容でもう一度「記録する」を押すと再試行します(2 件にはなりません)。");
    // The same input again: the failed add is resent, not queued a second time.
    await dialog.getByRole("button", { name: "夕食に記録する" }).click();
    await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");

    // Another food in the same dialog: a second add; the first stays listed under its meal.
    await dialog.getByRole("button", { name: "別の食品を選ぶ" }).click();
    await pickFood(dialog, "ごはん", "ごはん(精白米)");
    await dialog.getByLabel("摂取量").fill("200");
    await dialog.getByRole("button", { name: "夕食に記録する" }).click();
    await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(meal(page, "夕食").getByRole("listitem").filter({ hasText: "(未保存)" })).toHaveCount(2);

    await context.setOffline(false);
    await expect(entryRow(page, "夕食", "サラダチキン(プレーン)")).toContainText("100 g");
    await expect(entryRow(page, "夕食", "ごはん(精白米)")).toContainText("200 g");
    await expect(meal(page, "夕食")).not.toContainText("未保存");
    const day = await readDay(page, today);
    const dinner = day.meals.find((m) => m.meal === "dinner")!.entries;
    expect(dinner.map((e) => e.quantity).sort((a, b) => a - b)).toEqual([100, 200]);
  });

  test("with text in the search, the first Escape clears it and the second closes the dialog and returns focus", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const open = meal(page, "昼食").getByRole("button", { name: "昼食に追加" });
    await open.click();
    const dialog = addDialog(page);
    const search = dialog.getByLabel("食品を検索");
    await search.fill("ごはん");
    await expect(search).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(search).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
  });

  test("two foods added to the same meal while offline are both saved after reconnecting, once each", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const dialog = addDialog(page);
    // Searching needs the network; search both foods first so the picker has them while offline.
    await meal(page, "夕食").getByRole("button", { name: "夕食に追加" }).click();
    for (const [search, name] of [["ごはん", "ごはん(精白米)"], ["サラダチキン", "サラダチキン(プレーン)"]] as const) {
      // Wait for this search's own response (the unfiltered list also shows the food), so it is cached for offline.
      const searched = page.waitForResponse((response) => decodeURIComponent(response.url()).includes(`/api/v1/foods?q=${search}`));
      await dialog.getByLabel("食品を検索").fill(search);
      await searched;
      await expect(dialog.getByRole("button", { name: `${name}を選ぶ` })).toBeVisible();
    }
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await context.setOffline(true);

    await meal(page, "夕食").getByRole("button", { name: "夕食に追加" }).click();
    await pickFood(dialog, "サラダチキン", "サラダチキン(プレーン)");
    await dialog.getByLabel("摂取量").fill("100");
    await dialog.getByRole("button", { name: "夕食に記録する" }).click();
    await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(meal(page, "夕食")).toContainText("サラダチキン(プレーン) 100 g(未保存)");

    await meal(page, "夕食").getByRole("button", { name: "夕食に追加" }).click();
    await pickFood(dialog, "ごはん", "ごはん(精白米)");
    await dialog.getByLabel("摂取量").fill("200");
    await dialog.getByRole("button", { name: "夕食に記録する" }).click();
    await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await page.keyboard.press("Escape");
    await expect(meal(page, "夕食")).toContainText("ごはん(精白米) 200 g(未保存)");

    await context.setOffline(false);
    await expect(entryRow(page, "夕食", "サラダチキン(プレーン)")).toContainText("100 g");
    await expect(entryRow(page, "夕食", "ごはん(精白米)")).toContainText("200 g");
    await expect(meal(page, "夕食")).not.toContainText("未保存");
    const day = await readDay(page, today);
    expect(day.meals.find((m) => m.meal === "dinner")!.entries).toHaveLength(2);
  });

  test("an add the server refuses (food gone) is reported at the top and can be discarded", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await page.route("**/api/v1/food-entries", (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "Not found." } }) }) : route.continue(),
    );
    await meal(page, "間食").getByRole("button", { name: "間食に追加" }).click();
    const dialog = addDialog(page);
    await pickFood(dialog, "サラダチキン", "サラダチキン(プレーン)");
    await dialog.getByLabel("摂取量").fill("50");
    await dialog.getByRole("button", { name: "間食に記録する" }).click();
    await expect(dialog.getByText("この変更は保存できません(破棄してください)。")).toBeVisible();
    await page.keyboard.press("Escape");
    const refused = page.getByRole("alert").filter({ hasText: "対象の記録が見つかりません" });
    await expect(refused).toBeVisible();
    await expect(meal(page, "間食")).toContainText("(未保存)");
    await refused.getByRole("button", { name: "破棄" }).click();
    await expect(refused).toHaveCount(0);
    await expect(meal(page, "間食")).not.toContainText("(未保存)");
    await expect(meal(page, "間食")).toContainText("記録なし");
  });

  test("an add refused as invalid (the day became future) says why in the dialog and under its meal, and can be discarded", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await page.route("**/api/v1/food-entries", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { code: "future_date", message: "Future.", fields: { localDate: "Must not be after today." } } }) })
        : route.continue(),
    );
    await meal(page, "朝食").getByRole("button", { name: "朝食に追加" }).click();
    const dialog = addDialog(page);
    await pickFood(dialog, "サラダチキン", "サラダチキン(プレーン)");
    await dialog.getByLabel("摂取量").fill("50");
    await dialog.getByRole("button", { name: "朝食に記録する" }).click();
    await expect(dialog.getByText("未来の日付にはできません。")).toBeVisible();
    // The same input again: the refused add is replaced by the new attempt, not left behind as a second row.
    await dialog.getByRole("button", { name: "朝食に記録する" }).click();
    await expect(dialog.getByText("未来の日付にはできません。")).toBeVisible();
    await dialog.getByRole("button", { name: "閉じる" }).click();
    const pending = meal(page, "朝食").getByRole("listitem").filter({ hasText: "(未保存)" });
    await expect(pending).toHaveCount(1);
    await expect(pending).toContainText("未来の日付にはできません。");
    await pending.getByRole("button", { name: /^破棄/ }).click();
    await expect(meal(page, "朝食")).toContainText("記録なし");
    await expect(page.getByText(/未送信の変更が/)).toHaveCount(0);
  });
});

test.describe("correcting and deleting", () => {
  test("a correction of amount and meal recalculates from the snapshot; a correction of the day moves the record there", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "breakfast", quantity: 110 });
    await page.reload();

    const row = entryRow(page, "朝食", "サラダチキン(プレーン)");
    await row.getByRole("button", { name: "サラダチキン(プレーン)を訂正" }).click();
    const dialog = editDialog(page);
    await expect(dialog.getByLabel("摂取量")).toHaveValue("110");
    await expect(dialog.getByRole("button", { name: "別の食品を選ぶ" })).toHaveCount(0);
    // Logged as typed grams, so the estimated 1袋 of the same grams is not shown as taken (FOOD-14).
    await expect(dialog.getByRole("button", { name: /1袋/ })).toHaveAttribute("aria-pressed", "false");
    await dialog.getByRole("radio", { name: "夕食" }).click();
    await dialog.getByLabel("摂取量").fill("55");
    await expect(nutrient(dialog.locator(".fd-preview"), "カロリー")).toHaveText("58 kcal");
    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(meal(page, "朝食")).toContainText("記録なし");
    const moved = entryRow(page, "夕食", "サラダチキン(プレーン)");
    await expect(moved).toContainText("55 g");
    await expect(moved.locator(".ui-list-row__aside")).toHaveText("58 kcal");

    // The day: a future day is refused next to the input; yesterday moves it.
    await moved.getByRole("button", { name: "サラダチキン(プレーン)を訂正" }).click();
    await dialog.getByLabel("日付").fill(addDays(today, 1));
    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await expect(dialog.getByText("未来の日付にはできません。")).toBeVisible();
    await dialog.getByLabel("日付").fill(addDays(today, -1));
    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(meal(page, "夕食")).toContainText("記録なし");
    await page.goto(`/meals/${addDays(today, -1)}`);
    await expect(entryRow(page, "夕食", "サラダチキン(プレーン)")).toContainText("55 g");
  });

  test("delete shows the values first (Escape cancels), then removes the record", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await page.reload();
    const row = entryRow(page, "昼食", "ごはん(精白米)");
    // Idle save states take no room under the buttons (or under the lines they sit beside, FIX-32).
    const actions = (await row.locator(".ui-list-row__actions").boundingBox())!;
    const lowest = await row.evaluate((el) => Math.max(...Array.from(el.children, (part) => part.getBoundingClientRect().bottom)));
    const rowBox = (await row.boundingBox())!;
    expect(rowBox.y + rowBox.height - Math.max(actions.y + actions.height, lowest)).toBeLessThanOrEqual(24);
    await row.getByRole("button", { name: "ごはん(精白米)を削除" }).click();
    const confirm = page.getByRole("dialog", { name: "「ごはん(精白米)」を削除しますか" });
    await expect(confirm).toContainText("昼食・150 g");
    await expect(confirm).toContainText("234 kcal");
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(row).toBeVisible();

    await row.getByRole("button", { name: "ごはん(精白米)を削除" }).click();
    await confirm.getByRole("button", { name: "削除する" }).click();
    await expect(meal(page, "昼食")).toContainText("記録なし");
    await expect(page.getByRole("region", { name: "通知" })).toContainText("「ごはん(精白米)」を削除しました");
  });

  test("a delete after a correction elsewhere is a conflict: using the latest re-reads it, keeping mine deletes it", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const entry = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await page.reload();
    // The day is read by the client after hydration: wait for it, so the change below is made "elsewhere" after this screen read the day.
    await expect(entryRow(page, "昼食", "ごはん(精白米)")).toBeVisible();
    await patchEntry(page, entry.id, { version: entry.version, quantity: 200 });

    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await row.getByRole("button", { name: "ごはん(精白米)を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    const conflict = row.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("昼食・200 g");
    await conflict.getByRole("button", { name: "最新の値を使う" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(row).toContainText("200 g");
    await expect(page.getByText(/未送信の変更が/)).toHaveCount(0);

    await patchEntry(page, entry.id, { version: entry.version + 1, quantity: 250 });
    await row.getByRole("button", { name: "ごはん(精白米)を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    await row.getByRole("group", { name: /ほかの操作で更新されました/ }).getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(meal(page, "昼食")).toContainText("記録なし");
    const day = await readDay(page, today);
    expect(day.meals.flatMap((m) => m.entries)).toHaveLength(0);
  });

  test("a correction conflicting with one made elsewhere offers both values; keeping mine saves it", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const entry = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await page.reload();
    // The day is read by the client after hydration: wait for it, so the change below is made "elsewhere" after this screen read the day.
    await expect(entryRow(page, "昼食", "ごはん(精白米)")).toBeVisible();
    await patchEntry(page, entry.id, { version: entry.version, quantity: 200 });

    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("120");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");
    const conflict = row.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("昼食・200 g");
    await expect(conflict).toContainText("昼食・120 g");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(row).toContainText("120 g");
  });

  test("offline: two corrections of one record and then its deletion are all sent after reconnecting, without conflicting with themselves", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const entry = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    const kept = await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "lunch", quantity: 110 });
    await page.reload();
    // The day is read by the browser after the page loads: going offline before that leaves it loading (FIX-5).
    const rice = entryRow(page, "昼食", "ごはん(精白米)");
    await expect(rice).toBeVisible();
    await expect(entryRow(page, "昼食", "サラダチキン(プレーン)")).toBeVisible();
    await context.setOffline(true);

    // Same record, two corrections in a row (amount, then meal).
    await rice.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("180");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");
    await expect(rice).toContainText("訂正を保存中: 昼食・180 g");
    await rice.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await expect(editDialog(page).getByLabel("摂取量")).toHaveValue("180");
    await editDialog(page).getByRole("radio", { name: "間食" }).click();
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");

    // Another record: a correction, then its deletion.
    const chicken = entryRow(page, "昼食", "サラダチキン(プレーン)");
    await chicken.getByRole("button", { name: "サラダチキン(プレーン)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("100");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");
    await chicken.getByRole("button", { name: "サラダチキン(プレーン)を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();

    await context.setOffline(false);
    await expect(entryRow(page, "間食", "ごはん(精白米)")).toContainText("180 g");
    await expect(page.getByText(/未送信の変更が/)).toHaveCount(0);
    await expect(meal(page, "昼食")).toContainText("記録なし");
    const day = await readDay(page, today);
    const entries = day.meals.flatMap((m) => m.entries);
    expect(entries).toEqual([expect.objectContaining({ id: entry.id, quantity: 180, meal: "snack", version: entry.version + 2 })]);
    expect(entries.find((e) => e.id === kept.id)).toBeUndefined();
  });

  test("offline: a deletion that reaches the network just as the connection comes back does not overtake the correction made before it", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const entry = await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "lunch", quantity: 110 });
    await page.reload();
    const chicken = entryRow(page, "昼食", "サラダチキン(プレーン)");
    await expect(chicken).toBeVisible();
    await context.setOffline(true);
    // A request the page starts while offline is held until the connection is back, as when it
    // leaves just before the browser reconnects (FIX-5: the delete went first and the correction got 404).
    let reconnected!: () => void;
    const back = new Promise<void>((resolve) => (reconnected = resolve));
    const sent: string[] = [];
    await page.route(`**/api/v1/food-entries/${entry.id}`, async (route) => {
      sent.push(route.request().method());
      if (route.request().method() === "DELETE") await back;
      await route.continue();
    });

    await chicken.getByRole("button", { name: "サラダチキン(プレーン)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("100");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");
    await expect(chicken).toContainText("訂正を保存中: 昼食・100 g");
    await chicken.getByRole("button", { name: "サラダチキン(プレーン)を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await context.setOffline(false);
    reconnected();
    await expect(meal(page, "昼食")).toContainText("記録なし");
    await expect(page.getByText(/未送信の変更が/)).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: "対象の記録が見つかりません" })).toHaveCount(0);
    // The correction was acknowledged before the deletion went out.
    expect(sent.slice(sent.lastIndexOf("PATCH"))).toEqual(["PATCH", "DELETE"]);
    expect(sent.filter((method) => method === "DELETE")).toHaveLength(1);
    const day = await readDay(page, today);
    expect(day.meals.flatMap((m) => m.entries)).toHaveLength(0);
  });

  test("online: a deletion made while the correction before it failed on the server waits with that reason, and goes once the correction is retried", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const entry = await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "lunch", quantity: 110 });
    await page.reload();
    const chicken = entryRow(page, "昼食", "サラダチキン(プレーン)");
    await expect(chicken).toBeVisible();
    const sent: string[] = [];
    let serverDown = true;
    await page.route(`**/api/v1/food-entries/${entry.id}`, async (route) => {
      const method = route.request().method();
      sent.push(method);
      if (serverDown) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "Down." } }) });
      else await route.continue();
    });

    await chicken.getByRole("button", { name: "サラダチキン(プレーン)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("100");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");
    const correction = chicken.getByRole("status").filter({ hasText: "サーバーで問題が発生しました" }).first();
    await expect(correction).toBeVisible();
    await chicken.getByRole("button", { name: "サラダチキン(プレーン)を削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The deletion is not sent ahead of the correction; it waits, showing the correction's reason, with a retry.
    const retryDelete = chicken.getByRole("button", { name: "サラダチキン(プレーン)の削除を再試行" });
    await expect(retryDelete).toBeVisible();
    await expect(retryDelete.locator("xpath=..")).toContainText("サーバーで問題が発生しました");
    expect(sent).toEqual(["PATCH"]);

    // The server is back: retrying the correction alone sends the deletion after it.
    serverDown = false;
    await chicken.getByRole("button", { name: "サラダチキン(プレーン)の訂正を再試行" }).click();
    await expect(meal(page, "昼食")).toContainText("記録なし");
    await expect(page.getByText(/未送信の変更が/)).toHaveCount(0);
    expect(sent).toEqual(["PATCH", "PATCH", "DELETE"]);
    const day = await readDay(page, today);
    expect(day.meals.flatMap((m) => m.entries)).toHaveLength(0);
  });

  test("a correction refused as invalid by the server is shown under the record and can be discarded", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const entry = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await page.reload();
    await page.route(`**/api/v1/food-entries/${entry.id}`, (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { code: "validation_failed", message: "Invalid.", fields: { quantity: "Too big." } } }) })
        : route.continue(),
    );
    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("100");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await expect(editDialog(page).getByText("保存できない値があります(入力を見直してください)。")).toBeVisible();
    await editDialog(page).getByRole("button", { name: "閉じる" }).click();
    await expect(row).toContainText("保存できない値があります(入力を見直してください)。");
    await row.getByRole("button", { name: "破棄" }).click();
    await expect(row).not.toContainText("保存できない値があります(入力を見直してください)。");
    await expect(row).not.toContainText("訂正を保存中");
    await expect(row).toContainText("150 g");
  });

  test("a correction of a record deleted elsewhere is reported once at the top and the day is re-read", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    const entry = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await page.reload();
    // The day is read by the client after hydration: wait for it, so the change below is made "elsewhere" after this screen read the day.
    await expect(entryRow(page, "昼食", "ごはん(精白米)")).toBeVisible();
    const response = await page.request.delete(`/api/v1/food-entries/${entry.id}`, { headers: headers(), data: { version: entry.version } });
    expect(response.status()).toBe(204);

    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("100");
    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    const refused = page.getByRole("alert").filter({ hasText: "対象の記録が見つかりません" });
    await expect(refused).toHaveCount(1);
    await expect(meal(page, "昼食")).toContainText("記録なし");
    await refused.getByRole("button", { name: "破棄" }).click();
    await expect(refused).toHaveCount(0);
  });
});

test.describe("progress", () => {
  test("progress shows the share of the target in words and bar width, stops the bar at 100% above the target, and shows a 0 target without a share", async ({ page, context }) => {
    const { userId } = await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    // Grams a split cannot give (2 g, 0 g): a set saved in grams only, as stored before DESIGN-7.
    await insertTargetSet(userId, today, { calories: 2000, proteinG: 2, fatG: 0, carbG: 250 });
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await page.reload();

    const fill = (key: string) => total(page, key).locator(".ml-bar__fill");
    await expect(total(page, "calories")).toContainText("目標 2,000 kcal · 12%");
    await expect(fill("calories")).toHaveAttribute("style", /width: 12%/);
    await expect(total(page, "carbG")).toContainText("目標 250 g · 22%");
    await expect(fill("carbG")).toHaveAttribute("style", /width: 22%/);
    // Above the target: the share in words, the bar stopped at full width.
    await expect(total(page, "proteinG")).toContainText("目標 2 g · 188%");
    await expect(fill("proteinG")).toHaveAttribute("style", /width: 100%/);
    const track = (await total(page, "proteinG").locator(".ml-bar").boundingBox())!;
    const bar = (await fill("proteinG").boundingBox())!;
    expect(Math.round(bar.width)).toBe(Math.round(track.width));
    // A 0 g target: the target in words, no share and no bar.
    await expect(total(page, "fatG")).toContainText("目標 0 g");
    await expect(total(page, "fatG")).not.toContainText("%");
    await expect(total(page, "fatG").locator(".ml-bar")).toHaveCount(0);
  });

  test("/meals left open over midnight moves on to the new day", async ({ page, context }) => {
    await signIn(context);
    await page.clock.install({ time: new Date() });
    await page.goto("/meals");
    const today = await ownerToday(page);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", today);
    await page.clock.fastForward(24 * 60 * 60 * 1000);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", addDays(today, 1));
    await expect(dayNav(page).getByRole("button", { name: "次の日" })).toBeDisabled();
    await expect(dayNav(page).getByRole("button", { name: "次の日" })).toHaveAccessibleDescription("今日より先の日には移動できません。");
  });
});

test.describe("across midnight on /meals", () => {
  /** Puts the browser clock at `time` (owner's time zone Asia/Tokyo) on the owner's today. */
  async function openAt(page: Page, today: string, time: string) {
    await page.clock.install({ time: new Date(`${today}T${time}+09:00`) });
    await page.goto("/meals");
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", today);
  }

  test("an open correction dialog and its input stay across midnight; the day moves on after it is saved", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    await openAt(page, today, "23:59:30");
    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await editDialog(page).getByLabel("摂取量").fill("123");
    await page.clock.fastForward(90_000);
    await expect(editDialog(page)).toBeVisible();
    await expect(editDialog(page).getByLabel("摂取量")).toHaveValue("123");
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", today);

    await editDialog(page).getByRole("button", { name: "訂正を保存" }).click();
    await expect(editDialog(page)).toHaveCount(0);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", addDays(today, 1));
    expect((await readDay(page, today)).meals.flatMap((m) => m.entries)).toEqual([expect.objectContaining({ quantity: 123 })]);
  });

  test("an add dialog opened before midnight logs to the day it was opened on, and says which", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    await openAt(page, today, "23:59:30");
    await meal(page, "夕食").getByRole("button", { name: "夕食に追加" }).click();
    const dialog = addDialog(page);
    const shownDay = await dayNav(page).locator("time").textContent();
    await expect(dialog).toContainText(`記録先: ${shownDay}`);
    await page.clock.fastForward(90_000);
    await pickFood(dialog, "ごはん", "ごはん(精白米)");
    await dialog.getByLabel("摂取量").fill("150");
    await dialog.getByRole("button", { name: "夕食に記録する" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await readDay(page, today)).meals.flatMap((m) => m.entries)).toHaveLength(1);
    expect((await readDay(page, addDays(today, 1))).meals.flatMap((m) => m.entries)).toHaveLength(0);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", addDays(today, 1));
  });

  for (const how of ["confirming the same input again in the open dialog", "retrying the unsaved row after closing the dialog"] as const) {
    test(`an add whose response is lost at 23:59, then midnight: ${how} records it once, on the first day`, async ({ page, context }) => {
      await signIn(context);
      const today = await ownerToday(page);
      // The first POST reaches the server, but its response is lost.
      let lost = false;
      await page.route("**/api/v1/food-entries", async (route) => {
        if (route.request().method() !== "POST" || lost) return route.continue();
        lost = true;
        await route.fetch();
        await route.abort("internetdisconnected");
      });
      await openAt(page, today, "23:59:20");
      await meal(page, "夕食").getByRole("button", { name: "夕食に追加" }).click();
      const dialog = addDialog(page);
      await pickFood(dialog, "ごはん", "ごはん(精白米)");
      await dialog.getByLabel("摂取量").fill("150");
      await dialog.getByRole("button", { name: "夕食に記録する" }).click();
      await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");
      await page.clock.fastForward(90_000);

      if (how === "confirming the same input again in the open dialog") {
        await dialog.getByRole("button", { name: "夕食に記録する" }).click();
        await expect(dialog).toHaveCount(0);
      } else {
        await dialog.getByRole("button", { name: "閉じる" }).click();
        // Still unsent: the screen stays on the day it was made on, says why, links to today's own URL, and keeps the row and its retry.
        await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", today);
        await expect(page.locator(".ui-daynav-today")).toContainText("未保存の変更があるため、この日を表示しています。");
        await expect(page.getByRole("link", { name: "今日へ", exact: true })).toHaveAttribute("href", `/meals/${addDays(today, 1)}`);
        const pending = meal(page, "夕食").getByRole("listitem").filter({ hasText: "(未保存)" });
        await pending.getByRole("button", { name: /再試行/ }).click();
        await expect(pending).toHaveCount(0);
      }
      // Saved: nothing holds the screen any more, so `/meals` moves on to the new day.
      await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", addDays(today, 1));
      expect((await readDay(page, today)).meals.flatMap((m) => m.entries)).toHaveLength(1);
      expect((await readDay(page, addDays(today, 1))).meals.flatMap((m) => m.entries)).toHaveLength(0);
    });
  }

  test("an unsent add of another day is listed on the dated screen of a different day, with retry and discard", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    await page.goto(`/meals/${addDays(today, -1)}`);
    await page.route("**/api/v1/food-entries", (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue()));
    await meal(page, "朝食").getByRole("button", { name: "朝食に追加" }).click();
    const dialog = addDialog(page);
    await pickFood(dialog, "ごはん", "ごはん(精白米)");
    await dialog.getByLabel("摂取量").fill("150");
    await dialog.getByRole("button", { name: "朝食に記録する" }).click();
    await expect(dialog.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await dialog.getByRole("button", { name: "閉じる" }).click();

    await dayNav(page).getByRole("link", { name: /^次の日/ }).click();
    const other = page.getByRole("region", { name: "ほかの日の未保存の追加" });
    await expect(other).toContainText("ごはん(精白米) 150 g(未保存)");
    await expect(other).toContainText("朝食");
    await page.unrouteAll();
    await other.getByRole("button", { name: /再試行/ }).click();
    await expect(other).toHaveCount(0);
    expect((await readDay(page, addDays(today, -1))).meals.flatMap((m) => m.entries)).toHaveLength(1);
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("「食品を追加」 is within thumb reach above the bottom navigation, the last section clears it, and nothing scrolls sideways", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    await expect(meal(page, "間食")).toBeVisible();
    const add = page.getByRole("button", { name: "食品を追加" });
    const box = (await add.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(844 - 160);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    await expectTapTarget(add);
    await expectTapTarget(dayNav(page).getByRole("link", { name: /^前の日/ }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = (await page.locator(".ml-disclaimer").boundingBox())!;
    const after = (await add.boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(after.y);

    // The dialog opens as a bottom sheet with the slot preset, and keeps focus inside.
    await add.click();
    const dialog = addDialog(page);
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await expect(dialog.getByRole("radio", { checked: true })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

/**
 * FIX-14: below 1024px 「メニューから追加」 and 「食品を追加」 sit on one opaque container (the high surface, as Today's
 * actions), so the gap between them never shows the meals scrolled under them and a tap there does not reach them.
 */
for (const width of [390, 320]) {
  for (const locale of ["ja", "en"] as const) {
    test(`${width}px ${locale}: the adds share one opaque container over scrolled meals`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(context);
      const today = await ownerToday(page);
      for (const slot of ["breakfast", "lunch", "dinner", "snack"]) {
        await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: slot, quantity: 150 });
      }
      if (locale === "en") {
        const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
        expect(response.status()).toBe(200);
      }
      await page.goto(`/meals/${today}`);
      await expect(page.locator(".ml-meal .ui-list-row").first()).toBeVisible();
      const bar = page.locator(".ml-add-bar--end");
      const fromMenu = bar.getByRole("button", { name: locale === "en" ? "Add from a menu" : "メニューから追加", exact: true });
      const add = bar.getByRole("button", { name: locale === "en" ? "Add food" : "食品を追加", exact: true });
      await expect(fromMenu).toBeVisible();
      await expect(add).toBeVisible();
      // Meals pass under the bar.
      await page.evaluate(() => window.scrollTo(0, 300));

      const { buttons } = await expectOpaqueFloatingBar(page, bar, [fromMenu, add]);
      await expectTapTarget(fromMenu);
      await expectTapTarget(add);
      // "Add food" stays the right one, 16px from the edge, within thumb reach.
      expect(buttons[1].x + buttons[1].width).toBe(width - 16);
      expect(buttons[1].y + buttons[1].height).toBeGreaterThan(844 - 160);
      // The outlined one has no fill of its own: it takes the bar's surface.
      const fills = await fromMenu.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el.parentElement!).backgroundColor]);
      expect(fills[0]).toBe(fills[1]);
      await expectPhraseBreaks(fromMenu, locale === "en" ? ["Add", "from", "a", "menu"] : ["メニューから", "追加"]);
      await expectPhraseBreaks(add, locale === "en" ? ["＋", "Add", "food"] : ["＋", "食品を", "追加"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}

for (const width of [1024, 1280]) {
  test.describe(`PC (${width}px)`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("「メニューから追加」 and 「食品を追加」 sit in the page above the meals and cover no card at any scroll position (QA-3)", async ({ page, context }) => {
      await signIn(context);
      const today = await ownerToday(page);
      // Enough records that the meals run well past the first screen.
      for (const slot of ["breakfast", "lunch", "dinner", "snack"]) {
        await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: slot, quantity: 150 });
        await logFood(page, { name: "鶏卵(全卵・生)", localDate: today, meal: slot, quantity: 50 });
      }
      await page.goto(`/meals/${today}`);
      await expect(entryRow(page, "間食", "鶏卵(全卵・生)")).toBeVisible();
      await expect(page.locator("#main .ui-loading")).toHaveCount(0);
      const add = page.getByRole("button", { name: "食品を追加", exact: true });
      const fromMenu = page.getByRole("button", { name: "メニューから追加", exact: true });
      await expect(add).toBeVisible();
      await expect(fromMenu).toBeVisible();
      // Both on one row, above the summary and the meals, and the right one is the primary.
      const addBox = (await add.boundingBox())!;
      const menuBox = (await fromMenu.boundingBox())!;
      expect(Math.abs(addBox.y - menuBox.y)).toBeLessThan(1);
      expect(menuBox.x).toBeLessThan(addBox.x);
      expect(addBox.y + addBox.height).toBeLessThanOrEqual((await summary(page).boundingBox())!.y);
      await expectTapTarget(add);
      await expectTapTarget(fromMenu);

      const scrollMax = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      expect(scrollMax).toBeGreaterThan(400);
      for (const y of [0, Math.round(scrollMax / 3), Math.round((scrollMax * 2) / 3), scrollMax]) {
        await page.evaluate((top) => window.scrollTo(0, top), y);
        const overlaps = await page.evaluate(() => {
          const bar = Array.from(document.querySelectorAll(".ml-add-bar")).find((el) => el.checkVisibility())!.getBoundingClientRect();
          const hits = (r: DOMRect) => r.width > 0 && r.height > 0 && r.left < bar.right && bar.left < r.right && r.top < bar.bottom && bar.top < r.bottom;
          return Array.from(document.querySelectorAll("#main .ml-meal, #main .ui-layout--log > *, #main .ml-disclaimer, #main .ui-daynav, #main .ml-header"))
            .filter((el) => hits(el.getBoundingClientRect()))
            .map((el) => el.className);
        });
        expect(overlaps, `scrolled to ${y}`).toEqual([]);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  });
}

/**
 * The keyboard and reading order of the day screen follows what is seen (QA-5): on a phone the adds are fixed at
 * the bottom, so they come after the day's content; on a PC they sit right below the day navigation, so they come
 * right after it. Collects the names of what Tab reaches inside #main, starting from "Previous day".
 */
async function tabOrderInMain(page: Page): Promise<{ names: string[]; hidden: string[] }> {
  await dayNav(page).getByRole("link", { name: /^前の日/ }).focus();
  const names: string[] = [];
  const hidden: string[] = [];
  for (let i = 0; i < 80; i += 1) {
    const step = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || !document.querySelector("#main")!.contains(el)) return null;
      // A control reached with Tab is not left under the bar fixed at the bottom (its own buttons aside).
      const bar = Array.from(document.querySelectorAll(".ml-add-bar")).find((candidate) => candidate.checkVisibility())!;
      const box = bar.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      const covered = !bar.contains(el) && getComputedStyle(bar).position === "fixed" && rect.bottom > box.top && rect.top < box.bottom;
      // The name as read: the aria-label, or the text without the aria-hidden marks (＋, →).
      const copy = el.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
      return { name: el.getAttribute("aria-label") ?? (copy.textContent ?? "").replace(/\s+/g, " ").trim(), covered };
    });
    if (step === null) break;
    names.push(step.name);
    if (step.covered) hidden.push(step.name);
    await page.keyboard.press("Tab");
  }
  return { names, hidden };
}

for (const width of [390, 1280]) {
  test.describe(`Tab order at ${width}px (QA-5)`, () => {
    test.use({ viewport: { width, height: 844 } });

    test(width < 1024 ? "the bottom adds come after the day's content, where they are seen" : "the adds come right after the day navigation, where they are seen", async ({ page, context }) => {
      await signIn(context);
      const today = await ownerToday(page);
      const day = addDays(today, -3);
      await logFood(page, { name: "ごはん(精白米)", localDate: day, meal: "snack", quantity: 150 });
      await page.goto(`/meals/${day}`);
      await expect(entryRow(page, "間食", "ごはん(精白米)")).toBeVisible();
      await expect(page.locator("#main .ui-loading")).toHaveCount(0);
      const add = page.getByRole("button", { name: "食品を追加", exact: true });
      const fromMenu = page.getByRole("button", { name: "メニューから追加", exact: true });
      await expect(add).toBeVisible();
      await expect(fromMenu).toBeVisible();

      const { names: order, hidden } = await tabOrderInMain(page);
      expect(hidden).toEqual([]);
      // Each add is reached once (the copy for the other width is not in the order).
      expect(order.filter((name) => name === "食品を追加")).toHaveLength(1);
      expect(order.filter((name) => name === "メニューから追加")).toHaveLength(1);
      const at = (name: string) => order.indexOf(name);
      expect(order[0]).toMatch(/^前の日/);
      expect(order[1]).toMatch(/^次の日/);
      expect(order[2]).toBe("今日へ");
      expect(at("朝食に追加")).toBeGreaterThan(2);
      if (width < 1024) {
        // Last in the main area: after every meal's adds and the last record.
        expect(order.slice(-2)).toEqual(["メニューから追加", "食品を追加"]);
        expect(at("メニューから追加")).toBeGreaterThan(at("間食にメニューから追加"));
      } else {
        expect(order.slice(3, 5)).toEqual(["メニューから追加", "食品を追加"]);
      }

      // The add reached by Tab is the one on the screen: it opens the dialog and Escape returns focus to it.
      await add.focus();
      await page.keyboard.press("Enter");
      await expect(addDialog(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(addDialog(page)).toBeHidden();
      await expect(add).toBeFocused();
    });
  });
}

test.describe("English", () => {
  test("the day, meals, totals and no-data marks are translated", async ({ page, context }) => {
    await signIn(context);
    // The server's today, by URL: the browser's /meals may already be the next day near midnight (FIX-6).
    const today = await ownerToday(page);
    await page.goto(`/meals/${today}`);
    await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "breakfast", quantity: 110 });
    const english = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(english.status()).toBe(200);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Meals" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Breakfast", exact: true })).toContainText("Ready-to-eat chicken breast, plain");
    await expect(page.getByRole("region", { name: "Daily total" }).locator('[data-nutrient="sugarG"] .ml-total')).toHaveText("No data");
    await expect(page.getByRole("button", { name: "Add to Lunch", exact: true })).toBeVisible();
    await expect(page.getByRole("note").filter({ hasText: /not diagnosis, treatment or advice.*incomplete or unsuited/ })).toBeVisible();
  });
});
