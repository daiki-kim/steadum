import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { addDays, foodId, headers, meal, ownerToday, readDay, total } from "./support";

/**
 * "Add from a menu" on the meals day screen (B-025, spec 7.5, 2.2, 17.2):
 * the custom-menu adder of B-023 in a dialog of `/meals` and `/meals/[date]`,
 * the number of operations from the day screen, the day re-read after the
 * expansion (one row per food), and an unsent expansion across midnight.
 * Each test signs in as its own user.
 */

const RICE = "ごはん(精白米)"; // 156 kcal / 100 g
const EGG = "鶏卵(全卵・生)"; // 142 kcal / 100 g

const dayNav = (page: Page) => page.getByRole("navigation", { name: "日付の移動" });
const menuDialog = (page: Page) => page.getByRole("dialog", { name: "メニューから追加" });

async function createMenu(page: Page, name = "朝定食"): Promise<{ id: string }> {
  const response = await page.request.post("/api/v1/custom-menus", {
    headers: headers(),
    data: {
      name,
      items: [
        { foodId: await foodId(page, RICE), quantity: 150 },
        { foodId: await foodId(page, EGG), quantity: 50 },
      ],
    },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

/** Counts the user's clicks and key presses on the page from now on. */
async function countOperations(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __ops: { clicks: number; keys: number } };
    w.__ops = { clicks: 0, keys: 0 };
    document.addEventListener("click", () => (w.__ops.clicks += 1), true);
    document.addEventListener("keydown", () => (w.__ops.keys += 1), true);
  });
  return () => page.evaluate(() => (window as unknown as { __ops: { clicks: number; keys: number } }).__ops);
}

const namesIn = async (page: Page, date: string, slot: string) => (await readDay(page, date)).meals.find((m) => m.meal === slot)!.entries.map((entry) => (entry as unknown as { name: string }).name);

/** The first POST of an expansion reaches the server, but its answer is lost. */
async function loseFirstExpansionAnswer(page: Page) {
  let first = true;
  await page.route("**/api/v1/custom-menus/*/food-entries", async (route) => {
    if (!first) return route.continue();
    first = false;
    await route.fetch();
    await route.abort("internetdisconnected");
  });
}

test.describe("adding a menu from the meals screen", () => {
  test("links to the menus; 「メニューから追加」 → menu → slot → add is four operations, and the day shows each food as its own record at once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const today = await ownerToday(page);
    await createMenu(page);
    await expect(page.getByRole("navigation", { name: "食事のセクション" }).getByRole("link", { name: "メニュー" })).toHaveAttribute("href", "/meals/menus");
    await expect(meal(page, "夕食")).toContainText("記録なし");
    // The day is read (and cached) before the add, so the rows below come from the invalidation, not a first read.
    await expect(total(page, "calories")).toContainText("0");

    const operations = await countOperations(page);
    await page.getByRole("button", { name: "メニューから追加", exact: true }).click();
    const dialog = menuDialog(page);
    await dialog.getByRole("button", { name: "「朝定食」を選ぶ" }).click();
    await dialog.getByRole("radio", { name: "夕食" }).click();
    await dialog.getByRole("button", { name: "夕食に追加" }).click();
    await expect(page.getByText("「朝定食」の 2 品を夕食に追加しました")).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(await operations()).toEqual({ clicks: 4, keys: 0 });

    // Without a reload: two records under dinner, and the day's total follows.
    const rows = meal(page, "夕食").getByRole("list", { name: "夕食の食品" }).getByRole("listitem");
    await expect(rows.filter({ hasText: RICE })).toHaveCount(1);
    await expect(rows.filter({ hasText: EGG })).toHaveCount(1);
    await expect(meal(page, "夕食").getByRole("button", { name: `${RICE}を訂正` })).toBeVisible();
    await expect(meal(page, "夕食").getByRole("button", { name: `${EGG}を訂正` })).toBeVisible();
    await expect(total(page, "calories")).toContainText("305");
    expect(await namesIn(page, today, "dinner")).toEqual([RICE, EGG]);
  });

  test("from a meal's 「メニューから」 the slot is that meal: open → menu → add is three operations", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals");
    const today = await ownerToday(page);
    await createMenu(page);
    await expect(meal(page, "間食")).toBeVisible();

    const operations = await countOperations(page);
    await meal(page, "間食").getByRole("button", { name: "間食にメニューから追加" }).click();
    const dialog = menuDialog(page);
    await dialog.getByRole("button", { name: "「朝定食」を選ぶ" }).click();
    await expect(dialog.getByRole("radio", { name: "間食" })).toHaveAttribute("aria-checked", "true");
    await dialog.getByRole("button", { name: "間食に追加" }).click();
    await expect(dialog).toBeHidden();
    expect(await operations()).toEqual({ clicks: 3, keys: 0 });
    await expect(meal(page, "間食").getByRole("listitem").filter({ hasText: RICE })).toHaveCount(1);
    expect(await namesIn(page, today, "snack")).toEqual([RICE, EGG]);
  });

  test("on a dated screen the menu is added to that day, and the dialog says so", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    const yesterday = addDays(today, -1);
    await createMenu(page);
    await page.goto(`/meals/${yesterday}`);
    const shown = await dayNav(page).locator("time").textContent();
    await meal(page, "朝食").getByRole("button", { name: "朝食にメニューから追加" }).click();
    const dialog = menuDialog(page);
    await expect(dialog).toContainText(`記録先: ${shown}`);
    await dialog.getByRole("button", { name: "「朝定食」を選ぶ" }).click();
    await dialog.getByRole("button", { name: "朝食に追加" }).click();
    await expect(dialog).toBeHidden();
    await expect(meal(page, "朝食").getByRole("listitem").filter({ hasText: EGG })).toHaveCount(1);
    expect(await namesIn(page, yesterday, "breakfast")).toEqual([RICE, EGG]);
    expect(await namesIn(page, today, "breakfast")).toEqual([]);
  });
});

test.describe("a refused expansion", () => {
  for (const refusal of [
    { status: 404, body: { error: { code: "not_found", message: "Not found." } } },
    { status: 422, body: { error: { code: "future_date", message: "Future.", fields: { localDate: "Must not be after today." } } } },
  ]) {
    test(`refused with ${refusal.status}: after closing the dialog it stays under its meal with a way out (discard)`, async ({ page, context }) => {
      await signIn(context);
      await page.goto("/meals");
      const today = await ownerToday(page);
      await createMenu(page);
      await page.route("**/api/v1/custom-menus/*/food-entries", (route) => route.fulfill({ status: refusal.status, contentType: "application/json", body: JSON.stringify(refusal.body) }));
      await meal(page, "昼食").getByRole("button", { name: "昼食にメニューから追加" }).click();
      const dialog = menuDialog(page);
      await dialog.getByRole("button", { name: "「朝定食」を選ぶ" }).click();
      await dialog.getByRole("button", { name: "昼食に追加" }).click();
      await expect(dialog.getByRole("status").last()).not.toHaveAttribute("data-state", /idle|saving/);
      await dialog.getByRole("button", { name: "閉じる" }).click();

      const pending = meal(page, "昼食").getByRole("listitem").filter({ hasText: "メニュー「朝定食」の追加(未保存)" });
      await expect(pending).toBeVisible();
      await pending.getByRole("button", { name: /破棄/ }).click();
      await expect(pending).toHaveCount(0);
      await expect(meal(page, "昼食")).toContainText("記録なし");
      expect(await namesIn(page, today, "lunch")).toEqual([]);
    });
  }
});

test.describe("an expansion across midnight on /meals", () => {
  /** Opens `/meals` with the browser clock at `time` of `day` (Asia/Tokyo), a day before the server's today. */
  async function openAt(page: Page, day: string, time: string) {
    await page.clock.install({ time: new Date(`${day}T${time}+09:00`) });
    await page.goto("/meals");
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", day);
  }

  test("an open menu dialog keeps the day across midnight and adds to it; an unsent expansion stays on its day with its row and retry, then the screen moves on", async ({ page, context }) => {
    await signIn(context);
    const first = addDays(await ownerToday(page), -1);
    const next = addDays(first, 1);
    await createMenu(page);
    await loseFirstExpansionAnswer(page);
    await openAt(page, first, "23:59:20");

    await meal(page, "夕食").getByRole("button", { name: "夕食にメニューから追加" }).click();
    const dialog = menuDialog(page);
    const shown = await dayNav(page).locator("time").textContent();
    await dialog.getByRole("button", { name: "「朝定食」を選ぶ" }).click();

    // Past midnight with the dialog open and nothing sent yet: the screen stays on the first day under it.
    await page.clock.fastForward(90_000);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`記録先: ${shown}`);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", first);

    // The add goes to the day the dialog says; its answer is lost. The adder names the same day, in the screen's format,
    // and offers only its retry and discard (another slot would go out under the same key).
    await dialog.getByRole("button", { name: "夕食に追加" }).click();
    await expect(dialog.getByRole("status").filter({ hasText: "通信できず保存できませんでした" })).toBeVisible();
    await expect(dialog.getByRole("note")).toContainText(`${shown}・夕食への「朝定食」の追加が未送信です。`);
    await expect(dialog.getByRole("radio", { name: "間食" })).toBeHidden();
    await expect(dialog.getByRole("button", { name: /^(朝食|昼食|夕食|間食)に追加$/ })).toHaveCount(0);
    // The pressed add button is gone: focus is on the notice inside the dialog, not lost to the page (lessons).
    await expect(dialog.getByRole("note")).toBeFocused();

    // Closed while unsent: `/meals` stays on the first day, says why, and lists the expansion under its meal with retry.
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await page.clock.fastForward(60_000);
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", first);
    await expect(page.locator(".ui-daynav-today")).toContainText("未保存の変更があるため、この日を表示しています。");
    const pending = meal(page, "夕食").getByRole("listitem").filter({ hasText: "メニュー「朝定食」の追加(未保存)" });
    await expect(pending).toBeVisible();
    await pending.getByRole("button", { name: /再試行/ }).click();
    await expect(pending).toHaveCount(0);

    // Saved once, on the first day; nothing holds `/meals` any more, so it moves on.
    await expect(dayNav(page).locator("time")).toHaveAttribute("datetime", next);
    expect(await namesIn(page, first, "dinner")).toEqual([RICE, EGG]);
    expect(await namesIn(page, next, "dinner")).toEqual([]);
  });

  for (const way of ["retry", "discard"] as const) {
    test(`an unsent expansion of the previous day is listed on the new day; the same menu opened from another meal there names its own day and slot, and ${way === "retry" ? "its retry logs it once on that day" : "after discarding it the new slot is added to the new day"}`, async ({ page, context }) => {
      await signIn(context);
      const first = addDays(await ownerToday(page), -1);
      const next = addDays(first, 1);
      await createMenu(page);
      if (way === "retry") {
        await loseFirstExpansionAnswer(page);
      } else {
        // Never reaches the server, so discarding it loses nothing.
        let aborted = false;
        await page.route("**/api/v1/custom-menus/*/food-entries", async (route) => {
          if (aborted) return route.continue();
          aborted = true;
          await route.abort("internetdisconnected");
        });
      }
      await openAt(page, first, "23:59:20");

      await page.getByRole("button", { name: "メニューから追加", exact: true }).click();
      const dialog = menuDialog(page);
      await dialog.getByRole("button", { name: "「朝定食」を選ぶ" }).click();
      await dialog.getByRole("radio", { name: "昼食" }).click();
      await dialog.getByRole("button", { name: "昼食に追加" }).click();
      await expect(dialog.getByRole("status").filter({ hasText: "通信できず保存できませんでした" })).toBeVisible();
      const firstText = (await dayNav(page).locator("time").textContent())!;
      await dialog.getByRole("button", { name: "閉じる" }).click();
      await page.clock.fastForward(90_000);

      // To the new day's own URL: the first day's expansion is listed with its day (as the screen writes days) and meal.
      await page.getByRole("link", { name: "今日へ", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/meals/${next}$`));
      const nextText = (await dayNav(page).locator("time").textContent())!;
      const other = page.getByRole("region", { name: "ほかの日の未保存の追加" });
      await expect(other).toContainText("メニュー「朝定食」の追加(未保存)");
      await expect(other.locator(".ml-other-days__where")).toHaveText(`${firstText}・昼食`);

      // Opened from dinner on the new day: the adder names the first day and lunch, in the same format, and lets no other slot or day go out.
      await meal(page, "夕食").getByRole("button", { name: "夕食にメニューから追加" }).click();
      await expect(dialog).toContainText(`記録先: ${nextText}`);
      await dialog.getByRole("button", { name: "「朝定食」を選ぶ" }).click();
      const notice = dialog.getByRole("note");
      await expect(notice).toContainText(`${firstText}・昼食への「朝定食」の追加が未送信です。`);
      await expect(dialog.getByRole("radio", { name: "夕食" })).toBeHidden();
      await expect(dialog.getByRole("button", { name: /^(朝食|昼食|夕食|間食)に追加$/ })).toHaveCount(0);

      if (way === "retry") {
        await dialog.getByRole("button", { name: /再試行/ }).click();
        await expect(dialog).toBeHidden();
        await expect(other).toHaveCount(0);
        expect(await namesIn(page, first, "lunch")).toEqual([RICE, EGG]);
        expect((await readDay(page, next)).meals.flatMap((m) => m.entries)).toHaveLength(0);
      } else {
        await notice.getByRole("button", { name: "未送信の追加を破棄" }).click();
        await expect(other).toHaveCount(0);
        // The choices come back with the slot of the meal it was opened from; changing it is sent as chosen.
        await expect(dialog.getByRole("radio", { name: "夕食" })).toHaveAttribute("aria-checked", "true");
        await dialog.getByRole("radio", { name: "間食" }).click();
        await dialog.getByRole("button", { name: "間食に追加" }).click();
        await expect(dialog).toBeHidden();
        await expect(meal(page, "間食").getByRole("listitem").filter({ hasText: RICE })).toHaveCount(1);
        expect(await namesIn(page, next, "snack")).toEqual([RICE, EGG]);
        expect((await readDay(page, first)).meals.flatMap((m) => m.entries)).toHaveLength(0);
      }
    });
  }
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const lang of [
    { locale: "ja", snack: "間食", menus: "メニューから追加", foods: "食品を追加" },
    { locale: "en", snack: "Snack", menus: "Add from a menu", foods: "Add food" },
  ]) {
  test(`(${lang.locale}) 「メニューから追加」 sits next to 「食品を追加」 within thumb reach, and nothing scrolls sideways`, async ({ page, context }) => {
    await signIn(context);
    if (lang.locale === "en") expect((await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } })).status()).toBe(200);
    await page.goto("/meals");
    await expect(page.getByRole("region", { name: lang.snack, exact: true })).toBeVisible();
    const menus = page.getByRole("button", { name: lang.menus, exact: true });
    const foods = page.getByRole("button", { name: lang.foods, exact: true });
    const a = (await menus.boundingBox())!;
    const b = (await foods.boundingBox())!;
    expect(a.y + a.height).toBeGreaterThan(844 - 160);
    expect(a.y + a.height).toBeLessThanOrEqual(844);
    expect(a.height).toBeGreaterThanOrEqual(44);
    // Side by side, not overlapping.
    expect(a.x + a.width).toBeLessThanOrEqual(b.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
  }
});

test.describe("English", () => {
  test("the menu entry points are translated", async ({ page, context }) => {
    await signIn(context);
    const english = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(english.status()).toBe(200);
    await page.goto("/meals");
    await expect(page.getByRole("navigation", { name: "Meal sections" }).getByRole("link", { name: "Menus" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add from a menu", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add to Lunch from a menu" })).toBeVisible();
  });
});
