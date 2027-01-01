import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { addDays, headers, insertTargetSet, logFood, ownerToday } from "../meals/support";
import { spec15Note } from "../support/disclaimers";
import { expectOpaqueFloatingBar, expectPhraseBreaks } from "../support/floating-bar";
import { scrollToBottom, waitForTodayLoaded } from "../support/layout";
import { signIn } from "../support/login";
import { NOW as VISUAL_NOW, seedOwner } from "../visual/seed";

/**
 * The Today screen (B-042, spec 5) against the production build, a real
 * session and this run's database. Each test signs in as its own user.
 */

const nutrition = (page: Page) => page.getByRole("region", { name: "今日の栄養" });
const total = (page: Page, key: string) => nutrition(page).locator(`[data-nutrient="${key}"]`);
const meals = (page: Page) => page.getByTestId("today-meals");
const mealStatus = (page: Page, meal: string) => meals(page).getByRole("list", { name: "食事区分ごとの記録状態" }).locator(`[data-meal="${meal}"]`);
const workout = (page: Page) => page.getByTestId("today-workout");
const body = (page: Page) => page.getByTestId("today-body");
const bodyForm = (page: Page) => page.getByTestId("body-record-form");
const goal = (page: Page) => page.getByTestId("body-goal-panel");
/** The 目標 group (UI-8): its h2 and the goal panel, placed as one (UX-5). */
const goalGroup = (page: Page) => page.getByRole("region", { name: "目標", exact: true });
const actions = (page: Page) => page.getByRole("group", { name: "今日の操作" });
const headerDate = (page: Page) => page.locator(".td-date time");
const unsent = (page: Page) => page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ });

/** The notice under today's nutrition totals (spec 15), worded as the meals screen's. */
const nutritionDisclaimer = (page: Page) => page.locator(".td-nutrition .td-disclaimer");
// The spec 15 terms, not one phrasing (FIX-32).
const MEALS_DISCLAIMER_JA = spec15Note("ja", "nutrition");
const MEALS_DISCLAIMER_EN = spec15Note("en", "nutrition");
const GOAL_DISCLAIMER_JA = spec15Note("ja", "goal");
const GOAL_DISCLAIMER_EN = spec15Note("en", "goal");

async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { headers: headers(), data });
  expect(response.status(), `${path} ${await response.text()}`).toBe(201);
  return response.json();
}

const putBody = (page: Page, date: string, data: { weightKg: number; bodyFatPercent: number | null; version: number | null }) =>
  page.request.put(`/api/v1/body-records/${date}`, { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() }, data });

type DayTotals = Record<string, { value: number | null; complete: boolean }>;

async function dayTotals(page: Page, date: string): Promise<DayTotals> {
  const response = await page.request.get(`/api/v1/food-days/${date}`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { totals: DayTotals }).totals;
}

async function expectTapTarget(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "rendered").not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

test.describe("spec 5.1 contents", () => {
  test("today's calories and PFC against the target (words, %, bar; over 100% stops the bar), intake-only nutrients with 「判明分のみ」, and the four meals' state", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/today");
    const today = await ownerToday(page);
    // Grams a split cannot give (20 g at 2,000 kcal): a set saved in grams only, as stored before DESIGN-7.
    await insertTargetSet(userId, today, { calories: 2000, proteinG: 20, fatG: 50, carbG: 250 });
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
    // No sugar / fiber values: those totals are partial (spec 5.2).
    await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "lunch", quantity: 110 });
    await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "snack", quantity: 100 });
    // Another day's record does not count.
    await logFood(page, { name: "ごはん(精白米)", localDate: addDays(today, -1), meal: "breakfast", quantity: 300 });
    await page.reload();

    const totals = await dayTotals(page, today);
    const percent = (key: string, target: number) => {
      const value = totals[key]!.value;
      expect(value, `${key} is known`).not.toBeNull();
      return Math.round((value! / target) * 100);
    };
    const calories = percent("calories", 2000);
    const protein = percent("proteinG", 20);
    expect(calories).toBeGreaterThan(0);
    expect(calories).toBeLessThan(100);
    expect(protein).toBeGreaterThan(100);

    await expect(headerDate(page)).toHaveAttribute("datetime", today);
    await expect(total(page, "calories")).toContainText(`目標 2,000 kcal · ${calories}%`);
    await expect(total(page, "calories").locator(".ml-bar__fill")).toHaveAttribute("style", new RegExp(`width: ${calories}%`));
    await expect(total(page, "proteinG")).toContainText(`目標 20 g · ${protein}%`);
    await expect(total(page, "proteinG").locator(".ml-bar__fill")).toHaveAttribute("style", /width: 100%/);
    await expect(total(page, "fatG")).toContainText(`· ${percent("fatG", 50)}%`);
    await expect(total(page, "carbG")).toContainText(`· ${percent("carbG", 250)}%`);
    expect(totals.sugarG!.complete).toBe(false);
    await expect(total(page, "sugarG")).toContainText("判明分のみ");
    await expect(total(page, "fiberG")).toContainText("判明分のみ");
    await expect(total(page, "saltG")).toContainText("g");
    await expect(total(page, "saltG")).not.toContainText("判明分のみ");

    await expect(mealStatus(page, "breakfast")).toHaveText(/朝食\s*未記録/);
    await expect(mealStatus(page, "lunch")).toHaveText(/昼食\s*記録済み 2 品/);
    await expect(mealStatus(page, "dinner")).toHaveText(/夕食\s*未記録/);
    await expect(mealStatus(page, "snack")).toHaveText(/間食\s*記録済み 1 品/);
    await expect(meals(page).getByRole("heading", { name: "今日の食事はまだ記録されていません" })).toHaveCount(0);
  });

  test("today's sugar, fiber and salt intake: the amounts eaten today, summed over the day's foods (spec 5.1)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const today = await ownerToday(page);
    // An own food with every intake-only value known (per 100 g): the day's totals are complete.
    const food = await post<{ id: string }>(page, "/api/v1/foods", {
      name: "手作りグラノーラ",
      baseUnit: "g",
      calories: 450,
      proteinG: 10,
      fatG: 18,
      carbG: 62,
      sugarG: 12.4,
      fiberG: 6.2,
      saltG: 0.8,
    });
    await post(page, "/api/v1/food-entries", { foodId: food.id, localDate: today, meal: "breakfast", quantity: 150 });
    await post(page, "/api/v1/food-entries", { foodId: food.id, localDate: today, meal: "snack", quantity: 50 });
    // Another day's record does not count.
    await post(page, "/api/v1/food-entries", { foodId: food.id, localDate: addDays(today, -1), meal: "dinner", quantity: 300 });
    await page.reload();

    // 200 g in all: 24.8 g sugar, 12.4 g fiber, 1.6 g salt.
    await expect(total(page, "sugarG").locator(".ml-value")).toHaveText("24.8 g");
    await expect(total(page, "fiberG").locator(".ml-value")).toHaveText("12.4 g");
    await expect(total(page, "saltG").locator(".ml-value")).toHaveText("1.6 g");
    for (const key of ["sugarG", "fiberG", "saltG"]) await expect(total(page, key)).not.toContainText("判明分のみ");
  });

  test("the nutrition totals and the goal panel each say they do not replace medical advice (spec 15)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await expect(nutritionDisclaimer(page)).toBeVisible();
    await expect(nutritionDisclaimer(page)).toHaveText(MEALS_DISCLAIMER_JA);
    // The compact goal panel carries it with no goal set and with one in progress.
    await expect(goal(page)).toContainText("進行中の目標はありません");
    await expect(goal(page).locator(".goal-disclaimer")).toBeVisible();
    await expect(goal(page).locator(".goal-disclaimer")).toHaveText(GOAL_DISCLAIMER_JA);
    const today = await ownerToday(page);
    await putBody(page, addDays(today, -1), { weightKg: 72, bodyFatPercent: null, version: null });
    await post(page, "/api/v1/body-goals", { targetWeightKg: 68, targetBodyFatPercent: null });
    await page.reload();
    await expect(goal(page).getByTestId("goal-series-weight")).toBeVisible();
    await expect(goal(page).locator(".goal-disclaimer")).toBeVisible();
    await expect(goal(page).locator(".goal-disclaimer")).toHaveText(GOAL_DISCLAIMER_JA);
    await expect(nutritionDisclaimer(page)).toBeVisible();
    await expect(nutritionDisclaimer(page)).toHaveText(MEALS_DISCLAIMER_JA);
  });

  test("a new account: every part says what to do next, and the maps are there", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1, name: "今日" })).toBeVisible();

    await expect(meals(page).getByRole("heading", { name: "今日の食事はまだ記録されていません" })).toBeVisible();
    // Said once (FIX-27): no four 「未記録」 tiles under the heading.
    await expect(meals(page).getByRole("list", { name: "食事区分ごとの記録状態" })).toHaveCount(0);
    await expect(meals(page).getByRole("link", { name: "食事画面を開く" })).toHaveAttribute("href", `/meals/${await ownerToday(page)}`);
    await expect(actions(page).getByRole("link", { name: "食事を記録" })).toHaveAttribute("href", "/meals");
    await expect(meals(page).getByRole("button", { name: "メニューから追加" })).toBeVisible();
    await expect(nutrition(page)).toContainText("この日の栄養目標はありません");
    await expect(nutrition(page).getByRole("link", { name: "目標を設定する" })).toHaveAttribute("href", "/meals/targets");

    await expect(workout(page)).toContainText("進行中のセッションはありません");
    await expect(workout(page)).toContainText("テンプレートはまだありません");
    await expect(actions(page).getByRole("button", { name: "空のセッションを開始" })).toBeVisible();

    await expect(body(page).getByRole("heading", { name: "今日の体組成はまだ記録されていません" })).toBeVisible();
    await expect(goal(page)).toContainText("進行中の目標はありません");
    await expect(goal(page).getByRole("link", { name: "目標を設定する" })).toHaveAttribute("href", "/progress/goals");

    // UX-5: no shortcut cards (the navigation already links every area).
    await expect(page.getByRole("navigation", { name: "ショートカット" })).toHaveCount(0);
    await expect(page.getByRole("main").getByRole("link", { name: /^進捗/ })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "ワークアウトの継続" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "食事の継続" })).toBeVisible();
    await expect(page.getByText("AI", { exact: false })).toHaveCount(0);
  });

  test("starts an empty session from the primary action and lands on it; back on Today it is in progress with resume", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await actions(page).getByRole("button", { name: "空のセッションを開始" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]+$/);
    const sessionUrl = new URL(page.url()).pathname;

    await page.goto("/today");
    await expect(workout(page)).toContainText("進行中のセッション");
    await expect(workout(page)).toContainText("名称未設定のセッション");
    await expect(workout(page)).toContainText("本番 0 セット");
    const resume = actions(page).getByRole("link", { name: "セッションを再開" });
    await expect(resume).toHaveAttribute("href", sessionUrl);
    await resume.click();
    await expect(page).toHaveURL(new RegExp(`${sessionUrl}$`));
  });

  test("starts from a template; with a session in progress the start asks to resume or discard", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const catalog = (await (await page.request.get("/api/v1/exercises?category=chest")).json()) as { items: { id: string }[] };
    await post(page, "/api/v1/workout-templates", { name: "胸の日", exerciseIds: [catalog.items[0]!.id] });
    await page.reload();
    const start = workout(page).getByRole("button", { name: "テンプレート「胸の日」で開始" });
    await expect(start).toBeVisible();
    // FIX-28: with a session in progress the card offers no start, so the conflict comes from one begun elsewhere.
    const running = await post<{ id: string }>(page, "/api/v1/workout-sessions", {});
    await start.click();
    await expect(actions(page).getByRole("link", { name: "セッションを再開" })).toHaveAttribute("href", `/workouts/sessions/${running.id}`);
    const dialog = page.getByRole("dialog", { name: "進行中のセッションがあります" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "破棄して新しく開始" }).click();
    await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]+$/);
    expect(page.url()).not.toContain(running.id);
    const active = (await (await page.request.get("/api/v1/workout-sessions/active")).json()) as { session: { id: string; exercises: unknown[] } };
    expect(active.session.exercises).toHaveLength(1);
  });

  test("records today's 体組成 here, shows it, and the goal panel's 現在 and 目標まで follow with the record's date", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const today = await ownerToday(page);
    await putBody(page, addDays(today, -3), { weightKg: 72, bodyFatPercent: 20, version: null });
    await post(page, "/api/v1/body-goals", { targetWeightKg: 68, targetBodyFatPercent: 15 });
    await page.reload();

    // Current is the latest record, from three days ago, and says so.
    const weight = goal(page).getByTestId("goal-series-weight");
    await expect(weight.getByTestId("goal-current")).toHaveText("72 kg");
    await expect(weight.getByTestId("goal-current-date")).toContainText("の記録");
    await expect(weight.getByTestId("goal-to-target")).toHaveText("−4 kg");
    await expect(weight.getByTestId("goal-start")).toHaveCount(0);
    await expect(goal(page).getByTestId("goal-deadline")).toContainText("期限なし");

    await bodyForm(page).getByLabel("体重").fill("70.5");
    await bodyForm(page).getByRole("button", { name: "記録する" }).click();
    await expect(bodyForm(page).getByRole("status")).toContainText("保存しました");
    await expect(body(page).getByTestId("today-weight")).toHaveText("70.5 kg");
    await expect(body(page).getByTestId("today-body-fat")).toHaveText("未入力");
    await expect(weight.getByTestId("goal-current")).toHaveText("70.5 kg");
    await expect(weight.getByTestId("goal-to-target")).toHaveText("−2.5 kg");
    // The body fat Current is still the older record's: its own date tells them apart.
    const fat = goal(page).getByTestId("goal-series-body-fat");
    await expect(fat.getByTestId("goal-current")).toHaveText("20 %");
    expect(await fat.getByTestId("goal-current-date").textContent()).not.toBe(await weight.getByTestId("goal-current-date").textContent());
  });

  test("adds a custom menu to today from the dialog, and the meal state follows", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
    const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
    await post(page, "/api/v1/custom-menus", { name: "朝の定番", items: [{ foodId: rice.id, quantity: 150 }] });
    await page.reload();

    await meals(page).getByRole("button", { name: "メニューから追加" }).click();
    const dialog = page.getByRole("dialog", { name: "メニューから追加" });
    await expect(dialog).toContainText("記録先:");
    await dialog.getByRole("button", { name: "「朝の定番」を選ぶ" }).click();
    await dialog.getByRole("radio", { name: "夕食" }).click();
    await dialog.getByRole("button", { name: "夕食に追加" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(mealStatus(page, "dinner")).toContainText("記録済み 1 品");
  });
});

test.describe("unavailable reads", () => {
  test("each card says so with a retry when its read fails, and the retry loads it", async ({ page, context }) => {
    await signIn(context);
    // The day's body composition is read from the list (`?before=&limit=1`, QA-4).
    const failing = ["**/api/v1/food-days/*", "**/api/v1/workout-sessions/active", "**/api/v1/body-records?*"];
    for (const url of failing) await page.route(url, (route) => (route.request().method() === "GET" ? route.abort("internetdisconnected") : route.continue()));
    await page.goto("/today");
    const mealsAlert = meals(page).getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    const nutritionAlert = page.locator(".td-nutrition").getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    const workoutAlert = workout(page).getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    const bodyAlert = body(page).getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    for (const alert of [mealsAlert, nutritionAlert, workoutAlert, bodyAlert]) await expect(alert).toBeVisible();

    await page.unrouteAll();
    await mealsAlert.getByRole("button", { name: "再試行" }).click();
    // One read behind both: the meals and the nutrition card recover together.
    await expect(meals(page).getByRole("heading", { name: "今日の食事はまだ記録されていません" })).toBeVisible();
    await expect(nutrition(page)).toBeVisible();
    await expect(nutritionAlert).toHaveCount(0);
    await workoutAlert.getByRole("button", { name: "再試行" }).click();
    await expect(workout(page)).toContainText("進行中のセッションはありません");
    await bodyAlert.getByRole("button", { name: "再試行" }).click();
    await expect(body(page).getByRole("heading", { name: "今日の体組成はまだ記録されていません" })).toBeVisible();
  });
});

test.describe("a day without a 体組成 record (QA-4)", () => {
  test("opening /today asks nothing that answers 404, and still offers the empty state", async ({ page, context }) => {
    await signIn(context);
    const notFound: string[] = [];
    page.on("response", (response) => {
      if (response.status() === 404) notFound.push(`${response.request().method()} ${response.url()}`);
    });
    await page.goto("/today");
    await expect(body(page).getByRole("heading", { name: "今日の体組成はまだ記録されていません" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(notFound).toEqual([]);
  });
});

test.describe("unsent changes (spec 5.2)", () => {
  test("a 体組成 save that cannot reach the server keeps the input, is listed as unsent here and on other screens, and is resent once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const today = await ownerToday(page);
    await page.route(`**/api/v1/body-records/${today}`, (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue()));
    await bodyForm(page).getByLabel("体重").fill("66.6");
    await bodyForm(page).getByRole("button", { name: "記録する" }).click();
    await expect(bodyForm(page).getByRole("status")).toContainText("通信できず保存できませんでした");
    await expect(bodyForm(page).getByLabel("体重")).toHaveValue("66.6");
    await expect(unsent(page)).toBeVisible();

    await page.getByRole("navigation", { name: "メインナビゲーション" }).getByRole("link", { name: "食事" }).click();
    await expect(page).toHaveURL(/\/meals$/);
    await expect(unsent(page)).toBeVisible();

    await page.unroute(`**/api/v1/body-records/${today}`);
    await unsent(page).getByRole("button", { name: "すべて再試行" }).click();
    await expect(unsent(page)).toHaveCount(0);
    const saved = await page.request.get(`/api/v1/body-records/${today}`);
    expect(await saved.json()).toMatchObject({ weightKg: 66.6, version: 1 });
  });
});

test.describe("unsent menu adds on Today", () => {
  test("an add that cannot reach the server is listed under the meals with its day and meal, and its retry logs it once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    const today = await ownerToday(page);
    const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
    const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
    await post(page, "/api/v1/custom-menus", { name: "昼の定番", items: [{ foodId: rice.id, quantity: 150 }] });
    await page.reload();
    await page.route("**/api/v1/custom-menus/*/food-entries", (route) => route.abort("internetdisconnected"));

    await meals(page).getByRole("button", { name: "メニューから追加" }).click();
    const dialog = page.getByRole("dialog", { name: "メニューから追加" });
    await dialog.getByRole("button", { name: "「昼の定番」を選ぶ" }).click();
    await dialog.getByRole("radio", { name: "昼食" }).click();
    await dialog.getByRole("button", { name: "昼食に追加" }).click();
    await expect(dialog.getByRole("status").filter({ hasText: "通信できず保存できませんでした" })).toBeVisible();
    await dialog.getByRole("button", { name: "閉じる" }).click();

    const pending = meals(page).getByRole("region", { name: "未保存のメニュー追加" });
    await expect(pending).toContainText("メニュー「昼の定番」の追加(未保存)");
    await expect(pending).toContainText("昼食");
    await page.unrouteAll();
    await pending.getByRole("button", { name: /再試行/ }).click();
    await expect(pending).toHaveCount(0);
    await expect(mealStatus(page, "lunch")).toContainText("記録済み 1 品");
    const day = (await (await page.request.get(`/api/v1/food-days/${today}`)).json()) as { meals: { entries: unknown[] }[] };
    expect(day.meals.flatMap((meal) => meal.entries)).toHaveLength(1);
  });
});

test.describe("across midnight (page.clock, a day other than the run's)", () => {
  /** The browser clock at `time` (owner's time zone Asia/Tokyo) on `day`, then /today. */
  async function openAt(page: Page, day: string, time: string) {
    await page.clock.install({ time: new Date(`${day}T${time}+09:00`) });
    await page.goto("/today");
    await expect(headerDate(page)).toHaveAttribute("datetime", day);
  }

  test("left open, Today moves on to the new day and reads that day", async ({ page, context }) => {
    await signIn(context);
    const day = addDays(await ownerToday(page), -40);
    await logFood(page, { name: "ごはん(精白米)", localDate: day, meal: "breakfast", quantity: 150 });
    await openAt(page, day, "23:59:30");
    await expect(mealStatus(page, "breakfast")).toContainText("記録済み 1 品");
    await page.clock.fastForward(90_000);
    await expect(headerDate(page)).toHaveAttribute("datetime", addDays(day, 1));
    await expect(meals(page).getByRole("heading", { name: "今日の食事はまだ記録されていません" })).toBeVisible();
    await expect(mealStatus(page, "breakfast")).toHaveCount(0);
  });

  test("an open menu dialog keeps the day (and its 記録先) until it is closed", async ({ page, context }) => {
    await signIn(context);
    const day = addDays(await ownerToday(page), -40);
    await openAt(page, day, "23:59:30");
    await meals(page).getByRole("button", { name: "メニューから追加" }).click();
    const dialog = page.getByRole("dialog", { name: "メニューから追加" });
    const shown = await headerDate(page).textContent();
    await expect(dialog).toContainText(`記録先: ${shown}`);
    await page.clock.fastForward(90_000);
    await expect(dialog).toContainText(`記録先: ${shown}`);
    await expect(headerDate(page)).toHaveAttribute("datetime", day);
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(headerDate(page)).toHaveAttribute("datetime", addDays(day, 1));
  });

  test("the overwrite confirmation of 体組成 keeps the day until it is answered", async ({ page, context }) => {
    await signIn(context);
    const day = addDays(await ownerToday(page), -40);
    expect((await putBody(page, day, { weightKg: 70, bodyFatPercent: null, version: null })).status()).toBe(201);
    await openAt(page, day, "23:59:30");
    await expect(body(page).getByTestId("today-weight")).toHaveText("70 kg");
    await bodyForm(page).getByLabel("体重").fill("69");
    await bodyForm(page).getByRole("button", { name: "記録する" }).click();
    const confirm = page.getByRole("dialog", { name: /の記録を上書きしますか/ });
    await expect(confirm).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(confirm).toBeVisible();
    await expect(headerDate(page)).toHaveAttribute("datetime", day);
    await confirm.getByRole("button", { name: "上書きする" }).click();
    // Once saved nothing holds the screen: it moves on to the new day, which has no record yet.
    await expect(headerDate(page)).toHaveAttribute("datetime", addDays(day, 1));
    await expect(body(page).getByRole("heading", { name: "今日の体組成はまだ記録されていません" })).toBeVisible();
    expect(await (await page.request.get(`/api/v1/body-records/${day}`)).json()).toMatchObject({ weightKg: 69, version: 2 });
  });

  test("an unsent change of another screen does not hold Today: it moves on to the new day", async ({ page, context }) => {
    await signIn(context);
    const day = addDays(await ownerToday(page), -40);
    await page.clock.install({ time: new Date(`${day}T23:59:00+09:00`) });
    await page.goto("/meals/targets");
    await page.route("**/api/v1/nutrition-targets", (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue()));
    const targets = page.getByRole("form", { name: "栄養目標" });
    // The split starts at P 20 / F 25 / C 55: the kcal is enough for a save.
    await targets.getByLabel("カロリー").fill("2000");
    await targets.getByRole("button", { name: "目標を保存" }).click();
    await expect(targets.locator('[role="status"][data-state]').first()).toHaveAttribute("data-state", "networkError");

    await page.getByRole("navigation", { name: "メインナビゲーション" }).getByRole("link", { name: "今日" }).click();
    await expect(headerDate(page)).toHaveAttribute("datetime", day);
    await expect(unsent(page)).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(headerDate(page)).toHaveAttribute("datetime", addDays(day, 1));
    await expect(page.locator(".td-held")).toHaveCount(0);
    await expect(unsent(page)).toBeVisible();
  });

  test("a 体組成 entry refused here holds the day and says why; using the latest value discards it and Today moves on", async ({ page, context }) => {
    await signIn(context);
    const day = addDays(await ownerToday(page), -40);
    await openAt(page, day, "23:59:30");
    await expect(body(page).getByRole("heading", { name: "今日の体組成はまだ記録されていません" })).toBeVisible();
    // Recorded elsewhere after the screen read the day: this entry (made as a new record) is refused as a conflict.
    expect((await putBody(page, day, { weightKg: 70, bodyFatPercent: null, version: null })).status()).toBe(201);
    await bodyForm(page).getByLabel("体重").fill("69");
    await bodyForm(page).getByRole("button", { name: "記録する" }).click();
    const conflict = bodyForm(page).getByRole("button", { name: "最新の値を使う" });
    await expect(conflict).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(headerDate(page)).toHaveAttribute("datetime", day);
    await expect(page.locator(".td-held")).toContainText("未保存の変更か開いている確認があるため");

    await conflict.click();
    await expect(headerDate(page)).toHaveAttribute("datetime", addDays(day, 1));
    await expect(page.locator(".td-held")).toHaveCount(0);
    expect(await (await page.request.get(`/api/v1/body-records/${day}`)).json()).toMatchObject({ weightKg: 70, version: 1 });
  });

  test("an unsent 体組成 save keeps the day until it is sent, and records it on the day it was made", async ({ page, context }) => {
    await signIn(context);
    const day = addDays(await ownerToday(page), -40);
    await page.route(`**/api/v1/body-records/${day}`, (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue()));
    await openAt(page, day, "23:59:30");
    await bodyForm(page).getByLabel("体重").fill("71.2");
    await bodyForm(page).getByRole("button", { name: "記録する" }).click();
    await expect(bodyForm(page).getByRole("status")).toContainText("通信できず保存できませんでした");
    await page.clock.fastForward(90_000);
    await expect(headerDate(page)).toHaveAttribute("datetime", day);
    await expect(page.locator(".td-held")).toContainText("未保存の変更か開いている確認があるため");
    await expect(bodyForm(page).getByLabel("体重")).toHaveValue("71.2");

    await page.unroute(`**/api/v1/body-records/${day}`);
    await bodyForm(page).getByRole("status").getByRole("button", { name: /再試行/ }).click();
    await expect(headerDate(page)).toHaveAttribute("datetime", addDays(day, 1));
    expect(await (await page.request.get(`/api/v1/body-records/${day}`)).json()).toMatchObject({ weightKg: 71.2 });
    expect((await page.request.get(`/api/v1/body-records/${addDays(day, 1)}`)).status()).toBe(404);
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the start and log actions sit within thumb reach above the bottom navigation; the goal and maps are not on the first screen; nothing scrolls sideways", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await expect(page.getByRole("heading", { name: "ワークアウトの継続" })).toBeVisible();
    // The layout is measured once every card has loaded (FIX-3).
    await waitForTodayLoaded(page);
    const nav = (await page.locator(".ui-bottom-nav").boundingBox())!;
    for (const action of [actions(page).getByRole("button", { name: "空のセッションを開始" }), actions(page).getByRole("link", { name: "食事を記録" })]) {
      const box = (await action.boundingBox())!;
      expect(box.y + box.height).toBeGreaterThan(844 - 160);
      expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
      await expectTapTarget(action);
    }
    for (const secondary of [goalGroup(page), page.locator(".td-maps")]) {
      expect((await secondary.boundingBox())!.y).toBeGreaterThanOrEqual(844);
    }
    // Today's nutrition (the day at a glance) starts on the first screen.
    expect((await nutrition(page).boundingBox())!.y).toBeLessThan(844 / 2);
    // Its spec 15 notice is a small line under the totals, not a block ahead of them.
    const notice = nutritionDisclaimer(page);
    await expect(notice).toHaveCSS("font-size", "13px");
    const noticeBox = (await notice.boundingBox())!;
    const summaryBox = (await nutrition(page).boundingBox())!;
    expect(noticeBox.y).toBeGreaterThanOrEqual(summaryBox.y + summaryBox.height);
    // …and above the meals card, not over it.
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual((await meals(page).boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // At the bottom, the last part clears the action bar.
    await scrollToBottom(page);
    const last = (await page.locator(".td-maps").boundingBox())!;
    const bar = (await actions(page).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
  });

  test("a control reached with Tab is scrolled clear of the fixed action bar", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await expect(page.getByRole("heading", { name: "ワークアウトの継続" })).toBeVisible();
    // The empty maps' "Log a workout" / "Log a meal" links sit low on the page.
    const targets = page.locator(".td-maps a");
    await expect(targets.first()).toBeVisible();
    let checked = 0;
    for (let i = 0; i < 120 && checked < 2; i++) {
      await page.keyboard.press("Tab");
      const inMaps = await page.evaluate(() => document.activeElement?.closest(".td-maps") !== null && document.activeElement?.tagName === "A");
      if (!inMaps) continue;
      const focused = (await page.locator(":focus").boundingBox())!;
      const bar = (await actions(page).boundingBox())!;
      expect(focused.y + focused.height, await page.locator(":focus").textContent() ?? "").toBeLessThanOrEqual(bar.y);
      checked++;
    }
    expect(checked).toBe(2);
  });
});

/**
 * FIX-14: below 1024px the two floating actions sit on one opaque container (the high surface,
 * DESIGN.md: floating surfaces are opaque), so the gap between them never shows the cards that
 * scroll under them, and a tap in the gap does not reach the content beneath. With or without a
 * session in progress, a label that wraps is centred and breaks only between phrases.
 */
const PHRASES = {
  ja: { start: ["空の", "セッションを", "開始"], resume: ["セッションを", "再開"], meal: ["食事を", "記録"] },
  en: { start: ["Start", "an", "empty", "session"], resume: ["Resume", "session"], meal: ["Log", "a", "meal"] },
} as const;

for (const width of [390, 320]) {
  for (const locale of ["ja", "en"] as const) {
    for (const session of [false, true]) {
      test(`${width}px ${locale}, ${session ? "a session in progress" : "no session"}: the floating actions share one opaque container over scrolled content`, async ({ page, context }) => {
        await page.setViewportSize({ width, height: 844 });
        await signIn(context);
        if (locale === "en") {
          const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
          expect(response.status()).toBe(200);
        }
        if (session) await post(page, "/api/v1/workout-sessions", {});
        await page.goto("/today");
        await waitForTodayLoaded(page);
        const phrases = PHRASES[locale];
        const group = page.getByRole("group", { name: locale === "en" ? "Today's actions" : "今日の操作" });
        const workoutLabel = (session ? phrases.resume : phrases.start).join(locale === "en" ? " " : "");
        const workout = group.getByRole(session ? "link" : "button", { name: workoutLabel, exact: true });
        const meal = group.getByRole("link", { name: phrases.meal.join(locale === "en" ? " " : ""), exact: true });
        await expect(workout).toBeVisible();
        await expect(meal).toBeVisible();
        // Cards pass under the bar.
        await page.evaluate(() => window.scrollTo(0, 300));

        const { buttons } = await expectOpaqueFloatingBar(page, group, [workout, meal]);
        await expectTapTarget(workout);
        await expectTapTarget(meal);
        // The buttons stay where they were: 16px from the edges.
        expect(buttons[0].x).toBe(16);
        expect(buttons[1].x + buttons[1].width).toBe(width - 16);
        await expectPhraseBreaks(workout, [...(session ? phrases.resume : phrases.start)]);
        await expectPhraseBreaks(meal, [...phrases.meal]);
      });
    }
  }
}

test.describe("desktop (1280px)", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("multi-column cards: nutrition beside the session card, the maps under both, the actions in the header", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await expect(nutrition(page)).toBeVisible();
    const left = (await page.locator(".td-nutrition").boundingBox())!;
    const right = (await workout(page).boundingBox())!;
    expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
    expect(Math.abs(right.y - left.y)).toBeLessThan(4);
    const bar = (await actions(page).boundingBox())!;
    expect(bar.y).toBeLessThan(left.y);
    const maps = (await page.locator(".td-maps").boundingBox())!;
    expect(maps.x).toBeCloseTo(left.x, 0);
    expect(maps.x + maps.width).toBeCloseTo(right.x + right.width, 0);
  });

  // UX-5: without the shortcut cards, the goal panel is placed so that neither column runs far below the other:
  // under the right column's cards when the left column leaves room for it, across both columns otherwise.
  for (const width of [1280, 1024]) {
    test(`${width}px: the goal sits under the right column when there is room, else spans both; the columns end close together`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      const box = async (locator: Locator) => (await locator.boundingBox())!;
      const bottom = (b: { y: number; height: number }) => b.y + b.height;
      const layout = async () => {
        await page.waitForTimeout(300); // the placement follows the ResizeObserver
        const main = await box(page.locator(".td-column--main"));
        const side = await box(body(page));
        // The goal group (its heading and panel) is what is placed (UI-8).
        const panel = await box(goalGroup(page));
        const maps = await box(page.locator(".td-maps"));
        expect(maps.y).toBeGreaterThan(Math.max(bottom(main), bottom(side), bottom(panel)));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        return { main, side, panel, maps };
      };
      const expectInRightColumn = async () => {
        const { main, side, panel } = await layout();
        expect(panel.x).toBeCloseTo(side.x, 0);
        expect(panel.width).toBeCloseTo(side.width, 0);
        expect(panel.y).toBeGreaterThan(bottom(side));
        // The left column left room for at least half of it: neither column ends far below the other.
        expect(bottom(main) - panel.y).toBeGreaterThanOrEqual(panel.height / 2);
      };
      // Either placement, by the rule: under the right column only when the left column leaves room for half of it.
      const expectPlacedByRoom = async () => {
        const { main, side, panel, maps } = await layout();
        if (Math.abs(panel.x - side.x) < 1) {
          expect(bottom(main) - panel.y).toBeGreaterThanOrEqual(panel.height / 2);
        } else {
          expect(panel.x).toBeCloseTo(maps.x, 0);
          expect(panel.width).toBeCloseTo(maps.width, 0);
          expect(panel.y).toBeGreaterThan(Math.max(bottom(main), bottom(side)));
          // Its height under the right column, measured synchronously with the class taken off and put back, and the
          // goal's top margin and the grid's row gap there (the code takes both from the computed styles, UI-9).
          const { narrowHeight, margin, gap } = await page.evaluate(() => {
            const grid = document.querySelector(".td-grid")!;
            const goalEl = document.querySelector(".td-goal")!;
            grid.classList.remove("td-grid--wide-goal");
            const height = goalEl.getBoundingClientRect().height;
            const marginTop = parseFloat(getComputedStyle(goalEl).marginTop) || 0;
            const rowGap = parseFloat(getComputedStyle(grid).rowGap) || 0;
            grid.classList.add("td-grid--wide-goal");
            return { narrowHeight: height, margin: marginTop, gap: rowGap };
          });
          // Under the right column it would have had less room than half its height: the left column ends less than
          // that, plus the margin and the last right card's gap the room leaves out, below the right one.
          expect(margin).toBeGreaterThan(0);
          expect(gap).toBeGreaterThan(0);
          expect(bottom(main) - bottom(side)).toBeLessThan(narrowHeight / 2 + margin + gap);
        }
      };

      // A new account: no goal.
      await signIn(context);
      await page.goto("/today");
      await expect(goal(page)).toContainText("進行中の目標はありません");
      await expect(page.getByRole("heading", { name: "ワークアウトの継続" })).toBeVisible();
      // At 1280px the empty left column leaves room. At 1024px its unboxed empty states (FIX-27) leave less than half
      // the goal's height, so it spans both columns, by the rule.
      if (width === 1280) await expectInRightColumn();
      else {
        const { panel, maps } = await layout();
        expect(panel.x).toBeCloseTo(maps.x, 0);
        expect(panel.width).toBeCloseTo(maps.width, 0);
        await expectPlacedByRoom();
      }

      // An active goal (tall) on a day whose left cards are still the tall empty states.
      await putBody(page, await ownerToday(page), { weightKg: 72, bodyFatPercent: 20, version: null });
      await post(page, "/api/v1/body-goals", { targetWeightKg: 68, targetBodyFatPercent: 15 });
      await page.reload();
      await expect(goal(page).getByTestId("goal-series-body-fat")).toBeVisible();
      await expect(body(page)).toContainText("72");
      await expectPlacedByRoom();
    });

    test(`${width}px: on a full day the tall goal spans both columns above the maps`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.clock.setFixedTime(VISUAL_NOW);
      await seedOwner(page, context, "ja");
      await page.goto("/today");
      await expect(goal(page).getByTestId("goal-series-body-fat")).toBeVisible();
      await expect(page.locator('#main a[href^="/workouts/sessions/"]').first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "ワークアウトの継続" })).toBeVisible();
      await page.waitForTimeout(300);
      const main = (await page.locator(".td-column--main").boundingBox())!;
      const side = (await body(page).boundingBox())!;
      const panel = (await goalGroup(page).boundingBox())!;
      const maps = (await page.locator(".td-maps").boundingBox())!;
      expect(panel.x).toBeCloseTo(maps.x, 0);
      expect(panel.width).toBeCloseTo(maps.width, 0);
      expect(panel.y).toBeGreaterThan(Math.max(main.y + main.height, side.y + side.height));
      expect(maps.y).toBeGreaterThan(panel.y + panel.height);
      // Under the right column it would have hung more than half its height below the left column: the room the
      // right column leaves (less the groups' 8px margin) is under half the goal's height there (useWideGoal).
      const narrow = await page.locator(".td-grid").evaluate((grid) => {
        grid.classList.remove("td-grid--wide-goal");
        const height = grid.querySelector(".td-goal")!.getBoundingClientRect().height;
        grid.classList.add("td-grid--wide-goal");
        return height;
      });
      expect(narrow).toBeGreaterThan(panel.height);
      expect(main.y + main.height - (side.y + side.height) - 8).toBeLessThan(narrow / 2);
    });
  }

  test("the actions show a focus outline when reached with Tab", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/today");
    await expect(page.getByRole("heading", { name: "ワークアウトの継続" })).toBeVisible();
    const wanted = ["空のセッションを開始", "食事を記録"];
    const outlines = new Map<string, string>();
    for (let i = 0; i < 120 && outlines.size < wanted.length; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const style = getComputedStyle(el);
        const scope = el.closest(".td-actions");
        const name = (el.textContent ?? "").trim();
        return { name, scoped: scope !== null, outline: `${style.outlineStyle} ${style.outlineWidth}` };
      });
      if (info.scoped && wanted.includes(info.name)) outlines.set(info.name, info.outline);
    }
    expect([...outlines.keys()].sort()).toEqual([...wanted].sort());
    for (const [name, outline] of outlines) expect(outline, name).not.toMatch(/^none|\b0px$/);
  });
});

/**
 * STYLE-2 (PO, 2026-11-29): both actions are outlined with no fill of their own (they take the
 * surface they sit on: the page from 1024px, the opaque bar below it, FIX-14), the workout one in
 * the primary accent and the meal one in the secondary. Their text reads at 4.5:1 and their line
 * at 3:1 against that surface.
 */
async function outlined(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate((el) => {
    const rgb = (value: string) => value.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
    const luminance = (value: string) => {
      const [r, g, b] = rgb(value).map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    const token = (name: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const style = getComputedStyle(el);
    const bar = getComputedStyle(el.closest(".td-actions")!).backgroundColor;
    const page = /^rgba\(.*,\s*0\)$/.test(bar) ? getComputedStyle(document.body).backgroundColor : bar;
    const line = style.boxShadow.match(/rgba?\([^)]*\)/)?.[0] ?? "";
    return {
      background: style.backgroundColor,
      page,
      color: style.color,
      line,
      primary: token("--color-primary"),
      secondary: token("--color-secondary"),
      text: contrast(style.color, page),
      lineContrast: line ? contrast(line, page) : 0,
    };
  });
}

for (const width of [390, 1280]) {
  test.describe(`${width}px: the actions`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test("are outlined on the surface they sit on, workout in the primary accent and meal in the secondary", async ({ page, context }) => {
      await signIn(context);
      await page.goto("/today");
      await waitForTodayLoaded(page);
      const check = async (locator: Locator, tone: "primary" | "secondary") => {
        const look = await outlined(locator);
        expect(look.background, "no fill of its own").toBe(look.page);
        expect(look.color).toBe(look[tone]);
        expect(look.line).toBe(look[tone]);
        expect(look.text).toBeGreaterThanOrEqual(4.5);
        expect(look.lineContrast).toBeGreaterThanOrEqual(3);
      };
      const meal = actions(page).getByRole("link", { name: "食事を記録" });
      await check(actions(page).getByRole("button", { name: "空のセッションを開始" }), "primary");
      await check(meal, "secondary");

      // With a session in progress, its resume link takes the same outlined primary look.
      await actions(page).getByRole("button", { name: "空のセッションを開始" }).click();
      await expect(page).toHaveURL(/\/workouts\/sessions\/[0-9a-f-]+$/);
      await page.goto("/today");
      await waitForTodayLoaded(page);
      await check(actions(page).getByRole("link", { name: "セッションを再開" }), "primary");
      await check(meal, "secondary");
    });
  });
}

test.describe("English", () => {
  test("the screen is translated", async ({ page, context }) => {
    await signIn(context);
    const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
    expect(response.status()).toBe(200);
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Today's nutrition" })).toBeVisible();
    await expect(meals(page)).toContainText("No meals logged today yet");
    await expect(page.getByRole("group", { name: "Today's actions" }).getByRole("link", { name: "Log a meal" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Shortcuts" })).toHaveCount(0);
    await expect(nutritionDisclaimer(page)).toBeVisible();
    await expect(nutritionDisclaimer(page)).toHaveText(MEALS_DISCLAIMER_EN);
    await expect(goal(page).locator(".goal-disclaimer")).toBeVisible();
    await expect(goal(page).locator(".goal-disclaimer")).toHaveText(GOAL_DISCLAIMER_EN);
  });
});

/**
 * UX-7 (PO): inside "Today's meals" every block is the same distance from the
 * next one (the card title's 16px) — the empty state and the four meals, the
 * meals and the unsent adds, and the buttons — in every state.
 */
for (const width of [390, 1280]) {
  test.describe(`the meals card's spacing (${width}px)`, () => {
    test.use({ viewport: { width, height: 900 } });

    async function expectEvenGaps(page: Page, blocks: Locator[]) {
      const boxes: { y: number; height: number }[] = [];
      for (const block of blocks) {
        await expect(block).toBeVisible();
        boxes.push((await block.boundingBox())!);
      }
      const gaps = boxes.slice(1).map((box, i) => Math.round(box.y - (boxes[i]!.y + boxes[i]!.height)));
      expect(gaps).toEqual(gaps.map(() => 16));
    }

    const title = (page: Page) => meals(page).getByRole("heading", { level: 3 });
    const statusList = (page: Page) => meals(page).getByRole("list", { name: "食事区分ごとの記録状態" });
    const buttons = (page: Page) => meals(page).locator(".td-card-actions");

    test("empty, logged and with an unsent add: the blocks are 16px apart", async ({ page, context }) => {
      await signIn(context);
      await page.goto("/today");
      const today = await ownerToday(page);
      const empty = meals(page).locator(".ui-empty");
      await expect(empty.getByRole("heading", { name: "今日の食事はまだ記録されていません" })).toBeVisible();
      // Nothing logged says so once: the heading, no four "not logged" tiles under it (FIX-27).
      await expect(statusList(page)).toHaveCount(0);
      await expectEvenGaps(page, [title(page), empty, buttons(page)]);

      await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 150 });
      const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
      const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
      await post(page, "/api/v1/custom-menus", { name: "昼の定番", items: [{ foodId: rice.id, quantity: 150 }] });
      await page.reload();
      await expect(mealStatus(page, "lunch")).toContainText("記録済み 1 品");
      await expect(empty).toHaveCount(0);
      await expectEvenGaps(page, [title(page), statusList(page), buttons(page)]);

      await page.route("**/api/v1/custom-menus/*/food-entries", (route) => route.abort("internetdisconnected"));
      await meals(page).getByRole("button", { name: "メニューから追加" }).click();
      const dialog = page.getByRole("dialog", { name: "メニューから追加" });
      await dialog.getByRole("button", { name: "「昼の定番」を選ぶ" }).click();
      await dialog.getByRole("radio", { name: "昼食" }).click();
      await dialog.getByRole("button", { name: "昼食に追加" }).click();
      await expect(dialog.getByRole("status").filter({ hasText: "通信できず保存できませんでした" })).toBeVisible();
      await dialog.getByRole("button", { name: "閉じる" }).click();
      const pending = meals(page).getByRole("region", { name: "未保存のメニュー追加" });
      await expectEvenGaps(page, [title(page), statusList(page), pending, buttons(page)]);
    });
  });
}
