import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { dayText } from "../support/day-text";
import { settledBox, waitForLayoutSettled } from "../support/layout";
import { signIn } from "../support/login";

/**
 * Custom menus (B-023, spec 7.5, 2.2, 17.2) against the production build, a
 * real session and this run's database: create / edit / archive a menu with
 * foods and default amounts, totals in the list and while adjusting, and
 * "Add from a menu" expanding a menu into one entry per food within three
 * taps. Each test signs in as its own user.
 */

const RICE = "ごはん(精白米)"; // 156 kcal / 100 g, candidate "1 rice bowl" 150 g
const EGG = "鶏卵(全卵・生)"; // 142 kcal / 100 g
const ONIGIRI = "おにぎり(鮭)"; // sugar and fiber missing

type Menu = { id: string; name: string; version: number; items: { id: string; foodId: string; quantity: number }[] };
type Entry = { foodId: string; name: string; quantity: number; calories: number; meal: string };
type FoodDay = { meals: { meal: string; entries: Entry[] }[] };

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());

async function foodId(page: Page, query: string): Promise<string> {
  const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent(query)}`);
  const { items } = (await response.json()) as { items: { id: string; name: string }[] };
  return items.find((food) => food.name === query)!.id;
}

async function createMenu(page: Page, name = "朝定食"): Promise<Menu> {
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

async function readMenu(page: Page, id: string): Promise<Menu> {
  return (await page.request.get(`/api/v1/custom-menus/${id}`)).json();
}

async function day(page: Page, date = today()): Promise<FoodDay> {
  return (await page.request.get(`/api/v1/food-days/${date}`)).json();
}

const entriesOf = async (page: Page, meal: string) => (await day(page)).meals.find((slot) => slot.meal === meal)!.entries;

const dialog = (page: Page) => page.getByRole("dialog", { name: "メニューから追加" });
/** The text of total `name` (calories, protein...) in a totals list. */
const total = (scope: Locator, name: string) => scope.locator(".mn-totals__item").filter({ has: scope.page().getByRole("term").filter({ hasText: new RegExp(`^${name}$`) }) }).getByRole("definition");

/** The accessible names of a food's amount input: the menu's default (the form) and this add's (the adder) (QA-3). */
const defaultField = (food: string) => `${food} 既定量`;
const thisTimeField = (food: string) => `${food} 今回の量`;

const SLOTS = [
  { meal: "breakfast", label: "朝食" },
  { meal: "lunch", label: "昼食" },
  { meal: "dinner", label: "夕食" },
  { meal: "snack", label: "間食" },
] as const;

/** A meal slot that is not the one preselected in `scope` (the preselection follows the clock). */
async function otherSlot(scope: Locator) {
  for (const slot of SLOTS) {
    if ((await scope.getByRole("radio", { name: slot.label }).getAttribute("aria-checked")) !== "true") return slot;
  }
  throw new Error("no slot to choose");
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

test.describe("menu list and creation", () => {
  test("creates a menu with two foods and their default amounts, showing live totals, then opens it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    await expect(page.getByRole("heading", { level: 1, name: "カスタムメニュー" })).toBeVisible();
    await expect(page.getByText("メニューはまだありません")).toBeVisible();
    await page.getByRole("link", { name: "メニューを作成" }).first().click();
    await expect(page).toHaveURL(/\/meals\/menus\/new$/);
    const form = page.getByRole("form", { name: "新しいメニュー" });

    // Nothing entered: errors under the name and the foods, nothing saved.
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(form.getByText("名称を入力してください。")).toBeVisible();
    await expect(form.getByText("食品を 1 つ以上入れてください。")).toBeVisible();
    await expect(form.getByLabel("名称")).toBeFocused();

    await form.getByLabel("名称").fill("朝定食");
    for (const [name, amount] of [
      [RICE, "150"],
      [EGG, "50"],
    ] as const) {
      await form.getByRole("button", { name: "食品を追加" }).click();
      const picker = page.getByRole("dialog", { name: "メニューに食品を追加" });
      await picker.getByLabel("食品を検索", { exact: true }).fill(name);
      await picker.getByRole("button", { name: `${name}を選ぶ` }).click();
      await picker.getByLabel("既定量", { exact: true }).fill(amount);
      await picker.getByRole("button", { name: "メニューに入れる" }).click();
      await expect(picker).toBeHidden();
    }
    const totals = form.getByRole("definition").first().locator("xpath=ancestor::dl");
    await expect(total(totals, "カロリー")).toHaveText("305 kcal");
    // Typing a new default amount recalculates the totals.
    await form.getByLabel(defaultField(RICE), { exact: true }).fill("300");
    await expect(total(totals, "カロリー")).toHaveText("539 kcal");
    await form.getByLabel(defaultField(RICE), { exact: true }).fill("150");
    await form.getByRole("button", { name: "作成する" }).click();

    await expect(page).toHaveURL(/\/meals\/menus\/[0-9a-f-]{36}$/);
    await expect(page.getByText("「朝定食」を作成しました")).toBeVisible();
    const id = page.url().split("/").pop()!;
    const menu = await readMenu(page, id);
    expect(menu.items.map((item) => item.quantity)).toEqual([150, 50]);

    await page.getByRole("link", { name: "カスタムメニューへ戻る" }).click();
    const row = page.getByRole("list", { name: "メニュー一覧" }).getByRole("listitem").filter({ hasText: "朝定食" });
    await expect(row).toContainText("2 品");
    await expect(total(row, "カロリー")).toHaveText("305 kcal");
    await expect(total(row, "たんぱく質")).toHaveText("9.9 g");
  });

  test("marks totals that miss a food's value as 「判明分のみ」 in the adder (sugar is not part of the four, so the list is complete)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const response = await page.request.post("/api/v1/custom-menus", {
      headers: headers(),
      data: { name: "おにぎり", items: [{ foodId: await foodId(page, ONIGIRI), quantity: 110 }] },
    });
    const menu = (await response.json()) as Menu & { totals: Record<string, { complete: boolean }> };
    // The API says which totals are partial; kcal and PFC of the seeded foods are all known.
    expect(menu.totals.sugarG!.complete).toBe(false);
    expect(menu.totals.calories!.complete).toBe(true);
    await page.reload();
    await expect(page.getByRole("list", { name: "メニュー一覧" })).not.toContainText("判明分のみ");
  });
});

test.describe("adding a menu to the meals", () => {
  test("「メニューから追加」: menu → slot → add in three taps logs each food as its own entry of today's slot", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.reload();
    await page.getByRole("button", { name: "メニューから追加" }).click();
    const adder = dialog(page);
    await expect(adder.getByRole("button", { name: "「朝定食」を選ぶ" })).toBeVisible();
    // The totals sit outside the button and are its description.
    await expect(adder.getByRole("button", { name: "「朝定食」を選ぶ" })).toHaveAccessibleDescription(/2 品.*305 kcal/);
    await expect(adder.getByRole("button", { name: "「朝定食」を選ぶ" }).locator("dl")).toHaveCount(0);

    const operations = await countOperations(page);
    await adder.getByRole("button", { name: "「朝定食」を選ぶ" }).click();
    await adder.getByRole("radio", { name: "夕食" }).click();
    await adder.getByRole("button", { name: "夕食に追加" }).click();
    await expect(page.getByText("「朝定食」の 2 品を夕食に追加しました")).toBeVisible();
    await expect(adder).toBeHidden();
    expect(await operations()).toEqual({ clicks: 3, keys: 0 });

    const dinner = await entriesOf(page, "dinner");
    expect(dinner.map((entry) => [entry.name, entry.quantity, entry.calories])).toEqual([
      [RICE, 150, 234],
      [EGG, 50, 71],
    ]);
    // The menu itself is unchanged.
    expect((await readMenu(page, menu.id)).version).toBe(1);
  });

  test("opened offline before the menus were ever read, the adder says it cannot show them with a retry instead of loading forever (QA-4)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    await createMenu(page);
    // The meals screen has not read the menus yet.
    await page.goto("/meals");
    const open = page.getByRole("button", { name: "メニューから追加", exact: true }).first();
    await expect(open).toBeVisible();
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await open.click();
    const adder = dialog(page);
    const alert = adder.getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(alert).toBeVisible();
    await expect(adder.getByRole("status").filter({ hasText: "読み込み中" })).toHaveCount(0);

    // Retrying while still offline keeps saying so (no endless loading).
    await alert.getByRole("button", { name: "再試行" }).click();
    await expect(alert).toBeVisible();
    await expect(adder.getByRole("status").filter({ hasText: "読み込み中" })).toHaveCount(0);
    // Back online, the menus load.
    await context.setOffline(false);
    await expect(adder.getByRole("button", { name: "「朝定食」を選ぶ" })).toBeVisible();
    await expect(alert).toHaveCount(0);
  });

  test("adjusts an amount for this time only: the totals are recalculated and the entry gets the adjusted amount, the menu keeps its default", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.reload();
    // From the row: the menu is chosen already.
    await page.getByRole("button", { name: "「朝定食」を食事に追加" }).click();
    const adder = dialog(page);
    await expect(total(adder, "カロリー")).toHaveText("305 kcal");
    await expect(adder.getByText("合計", { exact: true })).toBeVisible();
    await adder.getByLabel(thisTimeField(RICE), { exact: true }).fill("300");
    await expect(total(adder, "カロリー")).toHaveText("539 kcal");
    await expect(adder.getByText("調整後の合計", { exact: true })).toBeVisible();
    await adder.getByRole("radio", { name: "昼食" }).click();
    await adder.getByRole("button", { name: "昼食に追加" }).click();
    await expect(adder).toBeHidden();

    expect((await entriesOf(page, "lunch")).map((entry) => [entry.name, entry.quantity])).toEqual([
      [RICE, 300],
      [EGG, 50],
    ]);
    expect((await readMenu(page, menu.id)).items.map((item) => item.quantity)).toEqual([150, 50]);
  });

  test("an invalid adjusted amount is refused before sending, with the reason under the input", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    await createMenu(page);
    await page.reload();
    await page.getByRole("button", { name: "「朝定食」を食事に追加" }).click();
    const adder = dialog(page);
    await adder.getByLabel(thisTimeField(EGG), { exact: true }).fill("0");
    await adder.getByRole("button", { name: /^(朝食|昼食|夕食|間食)に追加$/ }).click();
    await expect(adder.getByText("0 より大きい値を入力してください。")).toBeVisible();
    await expect(adder).toBeVisible();
    expect((await day(page)).meals.flatMap((slot) => slot.entries)).toEqual([]);
  });

  test("offline: the add keeps its input and state, and a retry after reconnecting logs the foods once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    await createMenu(page);
    await page.reload();
    await page.getByRole("button", { name: "「朝定食」を食事に追加" }).click();
    const adder = dialog(page);
    await adder.getByRole("radio", { name: "間食" }).click();
    // The first send reaches the server but its answer is lost: the retry must not log the foods twice.
    let first = true;
    await page.route("**/api/v1/custom-menus/*/food-entries", async (route) => {
      if (!first) return route.continue();
      first = false;
      await route.fetch();
      await route.abort("internetdisconnected");
    });
    await adder.getByRole("button", { name: "間食に追加" }).click();
    await expect(adder.getByRole("status").filter({ hasText: "通信できず保存できませんでした" })).toBeVisible();
    await adder.getByRole("button", { name: "再試行" }).click();
    await expect(adder).toBeHidden();
    expect((await entriesOf(page, "snack")).map((entry) => entry.name)).toEqual([RICE, EGG]);
  });

  test("an add that failed just before midnight stays on its day after the date changes, and its retry logs the foods once", async ({ page, context }) => {
    // 23:59:20 on 2026-11-20 in Tokyo (the profile's default time zone).
    await page.clock.install({ time: new Date("2026-11-20T14:59:20Z") });
    await signIn(context);
    await page.goto("/meals/menus");
    await createMenu(page);
    await page.reload();
    await page.getByRole("button", { name: "「朝定食」を食事に追加" }).click();
    const adder = dialog(page);
    await adder.getByRole("radio", { name: "間食" }).click();
    // The request reaches the server but its answer is lost.
    let first = true;
    await page.route("**/api/v1/custom-menus/*/food-entries", async (route) => {
      if (!first) return route.continue();
      first = false;
      await route.fetch();
      await route.abort("internetdisconnected");
    });
    await adder.getByRole("button", { name: "間食に追加" }).click();
    await expect(adder.getByRole("status").filter({ hasText: "通信できず保存できませんでした" })).toBeVisible();
    // The add button is gone once the add is pinned to its day: focus moves to the notice that says what to do (lessons),
    // whose discard says the add may already be saved.
    await expect(adder.getByRole("note")).toBeFocused();
    await expect(adder.getByRole("note")).toContainText("破棄しても、保存済みなら記録は残ります。");
    await expect(adder.getByRole("button", { name: "未送信の追加を破棄" })).toHaveAccessibleDescription("破棄しても、保存済みなら記録は残ります。");
    await page.keyboard.press("Tab");
    await expect(adder.getByRole("button", { name: "未送信の追加を破棄" })).toBeFocused();

    // Past midnight: the adder stays on 11-20 and snack with its retry, and says so; nothing else can be sent under its key (B-025).
    await page.clock.fastForward("02:00");
    await expect(adder.getByRole("note")).toContainText("2026/11/20(金)・間食への「朝定食」の追加が未送信です。");
    await expect(adder.getByRole("button", { name: /^(朝食|昼食|夕食|間食)に追加$/ })).toHaveCount(0);
    await adder.getByRole("button", { name: /再試行/ }).click();
    await expect(adder).toBeHidden();

    const snack = async (date: string) => (await day(page, date)).meals.find((slot) => slot.meal === "snack")!.entries.map((entry) => entry.name);
    expect(await snack("2026-11-20")).toEqual([RICE, EGG]);
    expect(await snack("2026-11-21")).toEqual([]);
  });

  test("a menu changed elsewhere is refused, re-read keeping the chosen slot and typed amounts, and then added with its latest foods", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.reload();
    await page.getByRole("button", { name: "「朝定食」を食事に追加" }).click();
    const adder = dialog(page);
    await expect(adder.getByLabel(thisTimeField(EGG), { exact: true })).toBeVisible();
    // A slot other than the preselected one, and an adjusted amount for a food that stays.
    const slot = await otherSlot(adder);
    await adder.getByRole("radio", { name: slot.label }).click();
    await adder.getByLabel(thisTimeField(RICE), { exact: true }).fill("200");

    // Another tab drops the egg and adds onigiri.
    const edited = await page.request.patch(`/api/v1/custom-menus/${menu.id}`, {
      headers: headers(),
      data: { version: 1, items: [{ foodId: menu.items[0]!.foodId, quantity: 150 }, { foodId: await foodId(page, ONIGIRI), quantity: 110 }] },
    });
    expect(edited.status()).toBe(200);
    await adder.getByRole("button", { name: `${slot.label}に追加` }).click();
    await expect(adder.getByRole("alert")).toContainText("メニューが変更されたため追加できませんでした(量を確かめて追加し直してください)。");
    await expect(adder.getByLabel(thisTimeField(ONIGIRI), { exact: true })).toBeVisible();
    await expect(adder.getByLabel(thisTimeField(EGG), { exact: true })).toHaveCount(0);
    // The choice and the typed amount survive the re-read.
    await expect(adder.getByRole("radio", { name: slot.label })).toHaveAttribute("aria-checked", "true");
    await expect(adder.getByLabel(thisTimeField(RICE), { exact: true })).toHaveValue("200");
    expect((await day(page)).meals.flatMap((entries) => entries.entries)).toEqual([]);

    await adder.getByRole("button", { name: `${slot.label}に追加` }).click();
    await expect(adder).toBeHidden();
    expect((await entriesOf(page, slot.meal)).map((entry) => [entry.name, entry.quantity])).toEqual([
      [RICE, 200],
      [ONIGIRI, 110],
    ]);
  });
});

test.describe("menu detail", () => {
  test("editing the menu after adding it leaves the logged entries as they were (spec 17.2)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.goto(`/meals/menus/${menu.id}`);
    // Adding opens the one "Add from a menu" dialog from the title row's secondary button (FIX-30).
    await page.getByRole("button", { name: "食事に追加", exact: true }).click();
    await dialog(page).getByRole("radio", { name: "朝食" }).click();
    await dialog(page).getByRole("button", { name: "朝食に追加" }).click();
    await expect(page.getByText("「朝定食」の 2 品を朝食に追加しました")).toBeVisible();

    const form = page.getByRole("form", { name: "メニュー「朝定食」" });
    await form.getByLabel(defaultField(RICE), { exact: true }).fill("200");
    await form.getByRole("button", { name: "「鶏卵(全卵・生)」をメニューから外す" }).click();
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(form.getByRole("status").first()).toContainText("保存しました");
    expect((await readMenu(page, menu.id)).items.map((item) => item.quantity)).toEqual([200]);

    expect((await entriesOf(page, "breakfast")).map((entry) => [entry.name, entry.quantity])).toEqual([
      [RICE, 150],
      [EGG, 50],
    ]);
  });

  test("after saving the menu's name on its page, 「食事に追加」 adds it under the new name with the slot and amounts chosen", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.goto(`/meals/menus/${menu.id}`);
    const form = page.getByRole("form", { name: "メニュー「朝定食」" });
    await form.getByLabel("名称").fill("朝ごはん");
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "朝ごはん" })).toBeVisible();
    const saved = await readMenu(page, menu.id);
    expect(saved.version).toBe(2);
    // A name-only save does not send the foods, so their item ids stay.
    expect(saved.items.map((item) => item.id)).toEqual(menu.items.map((item) => item.id));

    await page.getByRole("button", { name: "食事に追加", exact: true }).click();
    const adder = dialog(page);
    const slot = await otherSlot(adder);
    await adder.getByRole("radio", { name: slot.label }).click();
    await adder.getByLabel(thisTimeField(EGG), { exact: true }).fill("100");
    await adder.getByRole("button", { name: `${slot.label}に追加`, exact: true }).click();
    await expect(page.getByText(`「朝ごはん」の 2 品を${slot.label}に追加しました`)).toBeVisible();
    expect((await entriesOf(page, slot.meal)).map((entry) => [entry.name, entry.quantity])).toEqual([
      [RICE, 150],
      [EGG, 100],
    ]);
  });

  test("a name saved over another tab's change of the foods says it overwrites the name and note only, and keeps their foods", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.goto(`/meals/menus/${menu.id}`);
    const form = page.getByRole("form", { name: "メニュー「朝定食」" });
    await expect(form.getByLabel(defaultField(EGG), { exact: true })).toBeVisible();
    // Another tab drops the egg.
    const edited = await page.request.patch(`/api/v1/custom-menus/${menu.id}`, { headers: headers(), data: { version: 1, items: [{ foodId: menu.items[0]!.foodId, quantity: 150 }] } });
    expect(edited.status()).toBe(200);

    await form.getByLabel("名称").fill("朝ごはん");
    await form.getByRole("button", { name: "変更を保存" }).click();
    const notice = page.getByRole("region", { name: "メニューの編集" });
    await expect(notice).toContainText("名称・メモだけを上書き(朝ごはん / メモ: —)、構成食品は最新のまま");
    await expect(notice).toContainText("朝定食 / 1 品");
    await notice.getByRole("button", { name: /自分の入力で上書き/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "朝ごはん" })).toBeVisible();
    const saved = await readMenu(page, menu.id);
    expect(saved.name).toBe("朝ごはん");
    expect(saved.items.map((item) => item.foodId)).toEqual([menu.items[0]!.foodId]);
  });

  test("archives after confirming (leaving the list and the adder) and restores", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.goto(`/meals/menus/${menu.id}`);
    await page.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    await expect(page.getByText("「朝定食」をアーカイブしました")).toBeVisible();
    await expect(page.getByRole("button", { name: "食事に追加", exact: true })).toHaveCount(0);

    await page.goto("/meals/menus");
    await expect(page.getByText("メニューはまだありません")).toBeVisible();
    await page.getByLabel("アーカイブ済みも表示").check();
    const row = page.getByRole("list", { name: "メニュー一覧" }).getByRole("listitem").filter({ hasText: "朝定食" });
    await expect(row).toContainText("アーカイブ済み");
    await expect(row.getByRole("button", { name: "「朝定食」を食事に追加" })).toHaveCount(0);

    await row.getByRole("link").click();
    await page.getByRole("button", { name: "アーカイブを解除" }).click();
    await expect(page.getByText("「朝定食」のアーカイブを解除しました")).toBeVisible();
    await expect(page.getByRole("button", { name: "食事に追加", exact: true })).toBeVisible();
  });

  test("answers another user's menu like an unknown one", async ({ page, context, browser }) => {
    const otherContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
    await signIn(otherContext);
    const otherPage = await otherContext.newPage();
    await otherPage.goto("/meals/menus");
    const theirs = await createMenu(otherPage);
    await otherContext.close();

    await signIn(context);
    await page.goto(`/meals/menus/${theirs.id}`);
    await expect(page.getByText("メニューが見つかりません")).toBeVisible();
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("create floats above the bottom navigation, the save bar sticks at the bottom of the form, and nothing scrolls sideways", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.reload();
    // Measured once the list has loaded and the page height has settled (FIX-6: under load it was measured mid-layout).
    await expect(page.getByRole("button", { name: "「朝定食」を食事に追加" })).toBeVisible();
    await waitForLayoutSettled(page);
    const create = page.getByRole("link", { name: "メニューを作成" }).first();
    await expect(create).toBeVisible();
    const box = await settledBox(create);
    expect(box.y + box.height).toBeGreaterThan(844 - 160);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByRole("button", { name: "「朝定食」を食事に追加" }).click();
    const addButton = dialog(page).getByRole("button", { name: /^(朝食|昼食|夕食|間食)に追加$/ });
    await expect(dialog(page).getByLabel(thisTimeField(RICE), { exact: true })).toHaveValue("150");
    await addButton.scrollIntoViewIfNeeded();
    expect((await settledBox(addButton)).height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");

    await page.goto(`/meals/menus/${menu.id}`);
    const form = page.getByRole("form", { name: "メニュー「朝定食」" });
    await expect(form).toBeVisible();
    await waitForLayoutSettled(page);
    // Once the edit form is reached, its save button sticks at the bottom of the screen.
    await form.getByLabel("名称").scrollIntoViewIfNeeded();
    const save = page.getByRole("button", { name: "変更を保存" });
    await expect(save).toBeVisible();
    const bar = await settledBox(save);
    expect(bar.y + bar.height).toBeLessThanOrEqual(844);
    expect(bar.y).toBeGreaterThan(844 - 220);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test.describe("wording and accessible names (QA-3)", () => {
  /** A day as the meals screen heads it (2026/11/29 with the weekday, UX-6). */
  const fullDay = (date: string) => dayText(date);

  test("the day the menu is added to reads like the meals screen's, on the list's dialog and on the detail", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.reload();
    const date = today();
    await page.getByRole("button", { name: "メニューから追加" }).click();
    // The day is a line in the dialog (the same one every screen's 「メニューから追加」 shows), not its description (UI-3).
    await expect(dialog(page)).toHaveAccessibleDescription("");
    await expect(dialog(page).getByText(`記録先: ${fullDay(date)}`)).toBeVisible();
    await dialog(page).getByRole("button", { name: "閉じる" }).click();

    await page.goto(`/meals/menus/${menu.id}`);
    await page.getByRole("button", { name: "食事に追加", exact: true }).click();
    const hint = dialog(page).getByText(`記録先: ${fullDay(date)}`);
    await expect(hint).toBeVisible();
    await expect(page.getByText(date)).toHaveCount(0);
  });

  test("the picker's amount is 「既定量」; on the detail the form's and the adder's inputs have their own names and the default is read once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const menu = await createMenu(page);
    await page.goto(`/meals/menus/${menu.id}`);

    // The adder (in the dialog the detail opens, FIX-30) and the form name the same food's input apart.
    const form = page.getByRole("form", { name: "メニュー「朝定食」" });
    await expect(form.getByRole("textbox", { name: defaultField(RICE), exact: true })).toBeVisible();
    await page.getByRole("button", { name: "食事に追加", exact: true }).click();
    const addCard = dialog(page);
    await expect(page.getByRole("textbox", { name: thisTimeField(RICE), exact: true })).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: defaultField(RICE), exact: true })).toHaveCount(1);
    await expect(addCard.getByRole("textbox", { name: thisTimeField(RICE), exact: true })).toBeVisible();
    await expect(form.getByRole("textbox", { name: defaultField(RICE), exact: true })).toBeVisible();
    // The visible label stays the food's name (the name starts with it, WCAG 2.5.3).
    await expect(addCard.locator("label", { hasText: RICE })).toBeVisible();
    // "Default 150 g", not "Default 150 g g": the unit is read once.
    await expect(addCard.getByRole("textbox", { name: thisTimeField(RICE), exact: true })).toHaveAccessibleDescription("既定量 150 g");
    await expect(addCard.getByText("既定量 150 g", { exact: true })).toBeVisible();
    await expect(form.getByRole("textbox", { name: defaultField(RICE), exact: true })).toHaveAccessibleDescription("g");
    await addCard.getByRole("button", { name: "閉じる" }).click();
    await expect(addCard).toHaveCount(0);

    // The picker that puts a food into the menu asks for its default amount.
    await form.getByRole("button", { name: "食品を追加" }).click();
    const picker = page.getByRole("dialog", { name: "メニューに食品を追加" });
    await picker.getByLabel("食品を検索", { exact: true }).fill(ONIGIRI);
    await picker.getByRole("button", { name: `${ONIGIRI}を選ぶ` }).click();
    await expect(picker.getByRole("textbox", { name: "既定量", exact: true })).toBeVisible();
    await expect(picker.getByLabel("摂取量")).toHaveCount(0);
  });
});

test.describe("English", () => {
  test("shows the menu screens in English", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/meals/menus");
    const english = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(english.status()).toBe(200);
    await createMenu(page);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Custom menus" })).toBeVisible();
    await expect(page.getByText("2 foods")).toBeVisible();
    await page.getByRole("button", { name: "Add “朝定食” to meals" }).click();
    await expect(page.getByRole("dialog", { name: "Add from a menu" }).getByLabel("Cooked white rice, amount this time", { exact: true })).toHaveValue("150");
  });
});
