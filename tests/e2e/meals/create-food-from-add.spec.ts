import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { addDays, headers, meal, ownerToday, readDay } from "./support";

/**
 * "Add food" → nothing found → "Create a food" (UX-3, PO): the search text
 * becomes the new food's name (spaces tidied), and once created the add goes
 * on where it started — the same day and meal, with the new food chosen.
 * The catalog's own "Create food" carries its search text too.
 */

const addDialog = (page: Page) => page.getByRole("dialog", { name: "食品を追加" });
const newFoodForm = (page: Page) => page.getByRole("form", { name: "新しい食品" });

async function fillRequired(page: Page) {
  const form = newFoodForm(page);
  await form.getByLabel("カロリー").fill("420");
  await form.getByLabel("たんぱく質").fill("9");
  await form.getByLabel("脂質").fill("15");
  await form.getByLabel("炭水化物").fill("64");
}

test.describe("creating a food from the add dialog", () => {
  test("the search text becomes the name, and after creating, the add resumes on the same day and meal with the new food chosen", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const day = addDays(await ownerToday(page), -2);
    await page.goto(`/meals/${day}`);
    await meal(page, "昼食").getByRole("button", { name: "昼食に追加" }).click();
    const dialog = addDialog(page);
    // Full-width and repeated spaces around and inside the words.
    await dialog.getByLabel("食品を検索").fill("　 自家製　 グラノーラ  ");
    await expect(dialog.getByRole("heading", { name: "条件に合う食品はありません" })).toBeVisible();
    await dialog.getByRole("link", { name: "食品を作成" }).click();

    await expect(page).toHaveURL(/\/meals\/foods\/new\?/);
    await expect(newFoodForm(page).getByLabel("名称")).toHaveValue("自家製 グラノーラ");
    // The way back leads to the day the add was for.
    await expect(page.getByRole("link", { name: "食事へ戻る" })).toHaveAttribute("href", `/meals/${day}`);
    await fillRequired(page);
    await newFoodForm(page).getByRole("button", { name: "作成する" }).click();

    // Back on the day, the add dialog is open on the amount step of the new food, for lunch.
    await expect(page).toHaveURL(new RegExp(`/meals/${day}$`));
    await expect(page.getByRole("region", { name: "通知" })).toContainText("「自家製 グラノーラ」を作成しました");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("group", { name: "選んだ食品" })).toContainText("自家製 グラノーラ");
    await expect(dialog.getByRole("radio", { name: "昼食" })).toBeChecked();
    await dialog.getByLabel("摂取量").fill("60");
    await dialog.getByRole("button", { name: "昼食に記録する" }).click();
    await expect(dialog).toBeHidden();
    // No button opened the dialog this time: focus goes back to the "Add to Lunch" the add started from.
    await expect(meal(page, "昼食").getByRole("button", { name: "昼食に追加" })).toBeFocused();
    await expect(meal(page, "昼食")).toContainText("自家製 グラノーラ");
    const saved = await readDay(page, day);
    const lunch = saved.meals.find((section) => section.meal === "lunch")!;
    expect(lunch.entries).toHaveLength(1);
    expect(lunch.entries[0]).toMatchObject({ quantity: 60, localDate: day });

    // A reload does not open the dialog again (the hand-over is used once).
    await page.reload();
    await expect(meal(page, "昼食")).toContainText("自家製 グラノーラ");
    await expect(dialog).toHaveCount(0);
  });

  test("going back from the new food screen returns to the day without creating anything", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const today = await ownerToday(page);
    await page.getByRole("button", { name: "夕食に追加" }).click();
    await addDialog(page).getByLabel("食品を検索").fill("存在しない食品xyz");
    await addDialog(page).getByRole("link", { name: "食品を作成" }).click();
    await expect(newFoodForm(page).getByLabel("名称")).toHaveValue("存在しない食品xyz");
    await page.getByRole("link", { name: "食事へ戻る" }).click();
    await expect(page).toHaveURL(new RegExp(`/meals/${today}$`));
    await expect(addDialog(page)).toHaveCount(0);
  });

  test("the catalog's 「食品を作成」 for a search with no match carries the search text; the food then opens as before", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/foods?q=%E6%89%8B%E4%BD%9C%E3%82%8A%E3%83%97%E3%83%AA%E3%83%B3");
    await expect(page.getByRole("heading", { name: "条件に合う食品はありません" })).toBeVisible();
    await page.locator("#main .ui-empty").getByRole("link", { name: "「手作りプリン」を作成" }).click();
    await expect(newFoodForm(page).getByLabel("名称")).toHaveValue("手作りプリン");
    await expect(page.getByRole("link", { name: "食品カタログへ戻る" })).toBeVisible();
    await fillRequired(page);
    await newFoodForm(page).getByRole("button", { name: "作成する" }).click();
    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name: "手作りプリン" })).toBeVisible();
  });

  test("another user's food in the hand-over opens the add at the search step, as an unknown one", async ({ page, context, browser }) => {
    // Someone else's own food.
    const other = await browser.newContext();
    await signIn(other);
    const theirs = await other.request.post(`${process.env.E2E_BASE_URL}/api/v1/foods`, {
      headers: headers(),
      data: { name: "他人のグラノーラ", baseUnit: "g", calories: 400, proteinG: 8, fatG: 12, carbG: 66 },
    });
    expect(theirs.status()).toBe(201);
    const { id } = (await theirs.json()) as { id: string };
    await other.close();

    await signIn(context);
    await page.goto("/meals");
    const day = addDays(await ownerToday(page), -1);
    await page.goto(`/meals/${day}?addFood=${id}&meal=dinner`);
    const dialog = addDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radio", { name: "夕食" })).toBeChecked();
    await expect(dialog.getByLabel("食品を検索")).toBeVisible();
    await expect(dialog.getByRole("group", { name: "選んだ食品" })).toHaveCount(0);
    await expect(dialog).not.toContainText("他人のグラノーラ");
    await expect(page).toHaveURL(new RegExp(`/meals/${day}$`));
  });

  test("a day after today is not a way back: the new food screen leads to the catalog, and the day opens no add", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const tomorrow = addDays(await ownerToday(page), 1);
    await page.goto(`/meals/foods/new?name=%E6%98%8E%E6%97%A5%E3%81%AE%E9%A3%9F%E5%93%81&date=${tomorrow}&meal=lunch`);
    await expect(newFoodForm(page).getByLabel("名称")).toHaveValue("明日の食品");
    await expect(page.getByRole("link", { name: "食品カタログへ戻る" })).toBeVisible();
    await expect(page.getByRole("link", { name: "食事へ戻る" })).toHaveCount(0);
    await fillRequired(page);
    await newFoodForm(page).getByRole("button", { name: "作成する" }).click();
    // As without a way back: the new food's own screen.
    await expect(page).toHaveURL(/\/meals\/foods\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").at(-1)!;

    // The day screen given a future day drops the hand-over too.
    await page.goto(`/meals/${tomorrow}?addFood=${id}&meal=lunch`);
    await expect(page.getByRole("heading", { name: "未来の日付には記録できません" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/meals/${tomorrow}$`));
    await expect(addDialog(page)).toHaveCount(0);
  });

  test("the hand-over for a day after today is dropped, so it does not open the add once that day becomes today", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const today = await ownerToday(page);
    const created = await page.request.post("/api/v1/foods", {
      headers: headers(),
      data: { name: "日付またぎの食品", baseUnit: "g", calories: 100, proteinG: 1, fatG: 1, carbG: 20 },
    });
    expect(created.status()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const tomorrow = addDays(today, 1);
    // The browser at 23:59:30 of today in Tokyo (the profile's default time zone).
    await page.clock.install({ time: new Date(`${today}T23:59:30+09:00`) });
    await page.goto(`/meals/${tomorrow}?addFood=${id}&meal=lunch`);
    await expect(page.getByRole("heading", { name: "未来の日付には記録できません" })).toBeVisible();
    await page.clock.fastForward(60_000);
    // Now the day is today and can take records, but the hand-over was not kept for it.
    await expect(meal(page, "昼食").getByRole("button", { name: "昼食に追加" })).toBeVisible();
    await expect(addDialog(page)).toHaveCount(0);
  });
});

