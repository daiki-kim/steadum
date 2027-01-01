import { randomUUID } from "node:crypto";

import type { BrowserContext, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { entryRow, logFood, ownerToday, readDay } from "../meals/support";
import { signIn } from "../support/login";

/**
 * FIX-1: an edit form or correction dialog sends the version (and the
 * "changed?" baseline) of the record its draft was started from. When another
 * device saves the record and the screen reads it again while the user is
 * still editing (here: the connection drops and comes back, and TanStack
 * Query re-reads on reconnect), the save is a 409 with the conflict choice,
 * never a silent overwrite of the other device's change. Run against the
 * production build.
 */

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });
const conflictNotice = (page: Page) => page.getByRole("group", { name: /ほかの操作で更新されました/ });

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function patch(page: Page, path: string, data: unknown) {
  const response = await page.request.patch(path, { headers: headers(), data });
  expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
}

async function read<T>(page: Page, path: string): Promise<T> {
  return (await (await page.request.get(path)).json()) as T;
}

/** The connection drops and comes back while the user edits: the screen reads `path` again (and that read lands). */
async function reconnect(page: Page, context: BrowserContext, path: string) {
  const reread = page.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === path && response.ok());
  await context.setOffline(true);
  await context.setOffline(false);
  await reread;
}

/** Every request the page itself sends with `method` to `path` (the other device's requests go through `page.request`, which this does not see). */
function sent(page: Page, method: string, path: string) {
  const bodies: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === method && new URL(request.url()).pathname === path) bodies.push(request.postDataJSON());
  });
  return bodies;
}

test.describe("edit forms send the version their draft started from (FIX-1)", () => {
  test("menu: a note typed before another device renamed it and dropped a food is a conflict, not an overwrite of their name and foods", async ({ page, context }) => {
    await signIn(context);
    const foods = await Promise.all(
      ["自作グラノーラ", "自作プロテイン"].map((name) => post<{ id: string }>(page, "/api/v1/foods", { name, baseUnit: "g", calories: 400, proteinG: 10, fatG: 8, carbG: 70 })),
    );
    const menu = await post<{ id: string; version: number }>(page, "/api/v1/custom-menus", {
      name: "朝定食",
      items: foods.map((food) => ({ foodId: food.id, quantity: 50 })),
    });
    const api = `/api/v1/custom-menus/${menu.id}`;
    const patches = sent(page, "PATCH", api);
    await page.goto(`/meals/menus/${menu.id}`);
    const form = page.getByRole("form", { name: "メニュー「朝定食」" });
    await expect(form.getByLabel("名称", { exact: true })).toHaveValue("朝定食");

    await form.getByLabel("メモ(任意)").fill("自分のメモ");
    await patch(page, api, { version: menu.version, name: "別端末の定食", items: [{ foodId: foods[1]!.id, quantity: 80 }] });
    await reconnect(page, context, api);
    await expect(page.locator("#main .ui-page__header h1")).toHaveText("別端末の定食");
    // The input keeps what the user was looking at.
    await expect(page.locator("#main form").getByLabel("名称", { exact: true })).toHaveValue("朝定食");

    await page.getByRole("button", { name: "変更を保存", exact: true }).click();
    await expect(conflictNotice(page)).toBeVisible();
    expect(patches).toEqual([expect.objectContaining({ version: menu.version })]);
    const after = await read<{ name: string; note: string | null; items: { foodId: string; quantity: number }[] }>(page, api);
    expect(after).toMatchObject({ name: "別端末の定食", items: [{ foodId: foods[1]!.id, quantity: 80 }] });
    expect(after.note ?? "").toBe("");
  });

  test("exercise: a name typed before another device renamed it is a conflict", async ({ page, context }) => {
    await signIn(context);
    const exercise = await post<{ id: string; version: number }>(page, "/api/v1/exercises", { name: "片手ケーブルカール", category: "arms", equipment: "cable", recordMode: "weighted", sideMultiplier: 2 });
    const api = `/api/v1/exercises/${exercise.id}`;
    const patches = sent(page, "PATCH", api);
    await page.goto(`/workouts/exercises/${exercise.id}`);
    const name = page.locator("#main form").getByLabel("名称", { exact: true });
    await expect(name).toHaveValue("片手ケーブルカール");

    await name.fill("自分の名前");
    await patch(page, api, { version: exercise.version, name: "別端末の名前" });
    await reconnect(page, context, api);
    await expect(page.locator("#main .ui-page__header h1")).toHaveText("別端末の名前");
    await expect(name).toHaveValue("自分の名前");

    await page.getByRole("button", { name: "変更を保存", exact: true }).click();
    await expect(conflictNotice(page)).toBeVisible();
    expect(patches).toEqual([expect.objectContaining({ version: exercise.version })]);
    expect(await read<{ name: string }>(page, api)).toMatchObject({ name: "別端末の名前" });
  });

  test("food: a name typed before another device renamed it and changed its calories is a conflict", async ({ page, context }) => {
    await signIn(context);
    const food = await post<{ id: string; version: number }>(page, "/api/v1/foods", { name: "自作グラノーラ", baseUnit: "g", calories: 400, proteinG: 10, fatG: 8, carbG: 70 });
    const api = `/api/v1/foods/${food.id}`;
    const patches = sent(page, "PATCH", api);
    await page.goto(`/meals/foods/${food.id}`);
    const name = page.locator("#main form").getByLabel("名称", { exact: true });
    await expect(name).toHaveValue("自作グラノーラ");

    await name.fill("自分の名前");
    await patch(page, api, { version: food.version, name: "別端末の名前", calories: 500 });
    await reconnect(page, context, api);
    await expect(page.locator("#main .ui-page__header h1")).toHaveText("別端末の名前");
    await expect(name).toHaveValue("自分の名前");

    await page.getByRole("button", { name: "変更を保存", exact: true }).click();
    await expect(conflictNotice(page)).toBeVisible();
    expect(patches).toEqual([expect.objectContaining({ version: food.version })]);
    expect(await read<{ name: string; calories: number }>(page, api)).toMatchObject({ name: "別端末の名前", calories: 500 });
  });

  test("meal correction: an amount typed in the dialog before another device corrected the entry is a conflict", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    const entry = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    const api = `/api/v1/food-entries/${entry.id}`;
    const patches = sent(page, "PATCH", api);
    await page.goto(`/meals/${today}`);
    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await expect(row).toContainText("150 g");

    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    const dialog = page.getByRole("dialog", { name: "記録を訂正" });
    await dialog.getByLabel("摂取量").fill("120");
    // Same slot, so the row (and the open dialog) stays where it is.
    await patch(page, api, { version: entry.version, quantity: 200 });
    await reconnect(page, context, `/api/v1/food-days/${today}`);
    await expect(row).toContainText("200 g");
    await expect(dialog.getByLabel("摂取量")).toHaveValue("120");

    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");
    const conflict = row.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("昼食・200 g");
    await expect(conflict).toContainText("昼食・120 g");
    expect(patches).toEqual([expect.objectContaining({ version: entry.version, quantity: 120 })]);
    const day = await readDay(page, today);
    expect(day.meals.flatMap((meal) => meal.entries).find((logged) => logged.id === entry.id)).toMatchObject({ quantity: 200, meal: "lunch" });
  });

  test("meal correction: reopened after a saved correction and a later one elsewhere, the dialog starts from the entry as read again and saves without a conflict", async ({ page, context }) => {
    await signIn(context);
    const today = await ownerToday(page);
    const entry = await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    const api = `/api/v1/food-entries/${entry.id}`;
    const patches = sent(page, "PATCH", api);
    await page.goto(`/meals/${today}`);
    const row = entryRow(page, "昼食", "ごはん(精白米)");
    await expect(row).toContainText("150 g");
    const dialog = page.getByRole("dialog", { name: "記録を訂正" });

    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await dialog.getByLabel("摂取量").fill("120");
    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText("120 g");
    await expect.poll(() => readDay(page, today).then((day) => day.meals.flatMap((meal) => meal.entries).find((logged) => logged.id === entry.id)?.version)).toBe(2);

    await patch(page, api, { version: 2, quantity: 200 });
    await reconnect(page, context, `/api/v1/food-days/${today}`);
    await expect(row).toContainText("200 g");

    await row.getByRole("button", { name: "ごはん(精白米)を訂正" }).click();
    await expect(dialog.getByLabel("摂取量")).toHaveValue("200");
    await dialog.getByLabel("摂取量").fill("180");
    await dialog.getByRole("button", { name: "訂正を保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText("180 g");
    await expect(conflictNotice(page)).toHaveCount(0);
    expect(patches).toEqual([expect.objectContaining({ version: 1, quantity: 120 }), expect.objectContaining({ version: 3, quantity: 180 })]);
    const day = await readDay(page, today);
    expect(day.meals.flatMap((meal) => meal.entries).find((logged) => logged.id === entry.id)).toMatchObject({ quantity: 180, version: 4 });
  });

  for (const start of ["no set today", "today's set"] as const) {
    test(`nutrition targets (${start}): values typed before another device saved today's set are a conflict`, async ({ page, context }) => {
      await signIn(context);
      // 2,000 kcal at 20 / 30 / 50: P 100 g, F 67 g (66.7), C 250 g.
      const values = { calories: 2000, proteinPct: 20, fatPct: 30, carbPct: 50 };
      const first = start === "today's set" ? await post<{ version: number }>(page, "/api/v1/nutrition-targets", { ...values, version: null }) : null;
      const posts = sent(page, "POST", "/api/v1/nutrition-targets");
      await page.goto("/meals/targets");
      const form = page.getByRole("form", { name: "栄養目標" });
      await expect(form.getByTestId("current-target")).toHaveText(first ? "現在の目標: 2,000 kcal・P 100 g・F 67 g・C 250 g" : "現在の目標: 未設定");

      await form.getByLabel("カロリー").fill("1800");
      await form.getByLabel("たんぱく質").fill("25");
      await form.getByLabel("脂質").fill("25");
      await form.getByLabel("炭水化物").fill("50");
      // 2,500 kcal at 24 / 25 / 51: P 150 g, F 69 g (69.4), C 319 g (318.75).
      await post(page, "/api/v1/nutrition-targets", { calories: 2500, proteinPct: 24, fatPct: 25, carbPct: 51, version: first?.version ?? null });
      await reconnect(page, context, "/api/v1/nutrition-targets/history");
      await expect(form.getByTestId("current-target")).toHaveText("現在の目標: 2,500 kcal・P 150 g・F 69 g・C 319 g");
      await expect(form.getByLabel("カロリー")).toHaveValue("1800");

      await form.getByRole("button", { name: "目標を保存" }).click();
      await expect(conflictNotice(page)).toBeVisible();
      expect(posts).toEqual([expect.objectContaining({ version: first?.version ?? null })]);
      const history = await read<{ items: { calories: number }[] }>(page, "/api/v1/nutrition-targets/history");
      expect(history.items[0]).toMatchObject({ calories: 2500 });
    });
  }

  test("nutrition targets: a second save right after the first builds on the first's answer, not on itself as a conflict", async ({ page, context }) => {
    await signIn(context);
    const posts = sent(page, "POST", "/api/v1/nutrition-targets");
    // The history is not read again between the two saves: only the first save's answer can carry the version.
    await page.goto("/meals/targets");
    const form = page.getByRole("form", { name: "栄養目標" });
    await expect(form.getByTestId("current-target")).toHaveText("現在の目標: 未設定");
    await page.route("**/api/v1/nutrition-targets/history", (route) => route.abort());
    for (const [label, value] of [["カロリー", "2000"], ["たんぱく質", "20"], ["脂質", "30"], ["炭水化物", "50"]] as const) await form.getByLabel(label).fill(value);
    await form.getByRole("button", { name: "目標を保存" }).click();
    await expect(form.locator('[role="status"][data-state]').first()).toHaveAttribute("data-state", "saved");
    await form.getByLabel("カロリー").fill("2100");
    await form.getByRole("button", { name: "目標を保存" }).click();
    await expect.poll(() => posts.length).toBe(2);
    await expect(form.locator('[role="status"][data-state]').first()).toHaveAttribute("data-state", "saved");
    await expect(conflictNotice(page)).toHaveCount(0);
    expect(posts).toEqual([expect.objectContaining({ calories: 2000, version: null }), expect.objectContaining({ calories: 2100, version: 1 })]);
  });

  test("body correction: reopened over an unsent correction, a new one builds on that correction's version, not on a record read since", async ({ page, context }) => {
    await signIn(context);
    const { today } = await read<{ today: string }>(page, "/api/v1/body-records");
    const past = new Date(Date.parse(`${today}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
    const api = `/api/v1/body-records/${past}`;
    const putBody = (data: unknown) => page.request.put(api, { headers: headers(), data });
    expect((await putBody({ weightKg: 72, bodyFatPercent: null, version: null })).status()).toBe(201);
    const puts = sent(page, "PUT", api);
    await page.goto("/progress/body");
    const row = page.getByTestId(`body-record-${past}`);
    await expect(row).toContainText("72");

    // The correction cannot reach the server.
    await page.route(`**${api}`, (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue()));
    await row.getByRole("button", { name: /の記録を訂正$/ }).click();
    const edit = page.getByRole("dialog", { name: /の記録を訂正$/ });
    await edit.getByLabel("体重").fill("70.2");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await expect(edit.getByRole("status").last()).toContainText("通信できず保存できませんでした");
    await page.keyboard.press("Escape");

    // Away and back within the app (the typed input is gone, the unsent correction stays), while another device corrects the record.
    await page.getByRole("link", { name: "進捗へ戻る" }).click();
    expect((await putBody({ weightKg: 65, bodyFatPercent: 12, version: 1 })).status()).toBe(200);
    await page.getByRole("link", { name: "体組成を記録" }).click();
    await expect(row.locator(".body-values")).toContainText("65");

    await row.getByRole("button", { name: /の記録を訂正$/ }).click();
    await expect(edit.getByLabel("体重")).toHaveValue("70.2");
    await edit.getByLabel("体重").fill("69");
    await edit.getByRole("button", { name: "訂正を保存" }).click();
    await page.keyboard.press("Escape");

    await page.unroute(`**${api}`);
    await row.getByRole("status").filter({ hasText: "通信できず保存できませんでした" }).first().getByRole("button", { name: /再試行/ }).click();
    await expect(row.getByRole("group", { name: /ほかの操作で更新されました/ })).toBeVisible();
    expect(puts.length).toBeGreaterThanOrEqual(2);
    for (const body of puts) expect(body).toMatchObject({ version: 1 });
    expect((await read<{ items: unknown[] }>(page, "/api/v1/body-records")).items).toEqual([{ date: past, weightKg: 65, bodyFatPercent: 12, version: 2 }]);
  });

  test("goal: ending it from a dialog opened before another device ended it never overwrites that ending", async ({ page, context }) => {
    await signIn(context);
    const goal = await post<{ id: string; version: number }>(page, "/api/v1/body-goals", { targetWeightKg: 68 });
    const api = `/api/v1/body-goals/${goal.id}`;
    const patches = sent(page, "PATCH", api);
    await page.goto("/progress/goals");
    await page.getByTestId("goal-active").getByRole("button", { name: "達成として終了" }).click();
    const dialog = page.getByRole("dialog", { name: "目標を達成として終了しますか" });
    await expect(dialog).toBeVisible();

    await patch(page, api, { version: goal.version, status: "cancelled" });
    await reconnect(page, context, "/api/v1/body-goals");
    // The ended goal is no longer active: its ending (and the question about it) is gone.
    await expect(page.getByTestId("goal-new").getByRole("form")).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("goal-active").getByRole("button", { name: "達成として終了" })).toHaveCount(0);
    expect(patches).toEqual([]);
    const view = await read<{ active: unknown; past: { id: string; status: string }[] }>(page, "/api/v1/body-goals");
    expect(view).toMatchObject({ active: null, past: [{ id: goal.id, status: "cancelled" }] });
  });
});
