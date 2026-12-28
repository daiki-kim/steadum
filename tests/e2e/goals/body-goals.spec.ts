import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { addDays } from "../meals/support";
import { signIn } from "../support/login";

/**
 * Body goals (B-031, spec 9, 15, 17.3) against the production build with a real
 * session. Every test signs in as its own user, so goals are scoped to it.
 */

const API = "/api/v1/body-goals";
const origin = () => ({ Origin: process.env.E2E_BASE_URL! });

type Goal = { id: string; status: string; version: number; targetWeightKg: number; startWeightKg: number | null };
type View = { today: string; active: Goal | null; past: Goal[] };

async function viewOf(page: Page): Promise<View> {
  const res = await page.request.get(API);
  expect(res.status()).toBe(200);
  return res.json();
}

const startGoal = (page: Page, body: unknown) => page.request.post(API, { data: body, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
const endGoal = (page: Page, id: string, body: unknown) =>
  page.request.patch(`${API}/${id}`, { data: body, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
const putRecord = (page: Page, date: string, body: { weightKg: number; bodyFatPercent: number | null; version: number | null }) =>
  page.request.put(`/api/v1/body-records/${date}`, { data: body, headers: { "Idempotency-Key": randomUUID(), ...origin() } });

const active = (page: Page) => page.getByTestId("goal-active");
const newGoal = (page: Page) => page.getByTestId("goal-new");
const past = (page: Page) => page.getByTestId("goal-past");
const panel = (page: Page) => page.getByTestId("body-goal-panel");

test.describe("body goals API (production build, real session)", () => {
  test("one active goal: a second start is 409 until the first is ended; 401 without a session", async ({ page, baseURL, playwright }) => {
    await signIn(page.context());
    const empty = await viewOf(page);
    expect(empty).toMatchObject({ active: null, past: [], current: { weight: null, bodyFat: null } });
    expect((await putRecord(page, empty.today, { weightKg: 72, bodyFatPercent: 20, version: null })).status()).toBe(201);

    const first = await startGoal(page, { targetWeightKg: 68, targetBodyFatPercent: 15 });
    expect(first.status()).toBe(201);
    const goal = (await first.json()) as Goal;
    expect(goal).toMatchObject({ status: "active", startWeightKg: 72, version: 1 });

    const second = await startGoal(page, { targetWeightKg: 65 });
    expect(second.status()).toBe(409);
    expect(await second.json()).toMatchObject({ error: { code: "active_goal_exists" } });

    const ended = await endGoal(page, goal.id, { version: 1, status: "achieved" });
    expect(ended.status()).toBe(200);
    expect(await ended.json()).toMatchObject({ status: "achieved", version: 2 });
    expect((await startGoal(page, { targetWeightKg: 65 })).status()).toBe(201);
    expect(await viewOf(page)).toMatchObject({ active: { targetWeightKg: 65 }, past: [{ id: goal.id, status: "achieved" }] });

    const anonymous = await playwright.request.newContext({ baseURL });
    expect((await anonymous.get(API)).status()).toBe(401);
    await anonymous.dispose();
  });
});

test.describe("/progress/goals", () => {
  test("starts a goal, shows start/current/target and the differences, ends it, and lists it as past (spec 9.2, 17.3)", async ({ page }) => {
    await signIn(page.context());
    const { today } = await viewOf(page);
    expect((await putRecord(page, today, { weightKg: 72, bodyFatPercent: 20, version: null })).status()).toBe(201);

    // The progress screen's goal panel leads to the goal screen.
    await page.goto("/progress");
    await expect(panel(page)).toContainText("進行中の目標はありません");
    await panel(page).getByRole("link", { name: "目標を設定する" }).click();
    await expect(page).toHaveURL(/\/progress\/goals$/);
    await expect(page.getByRole("heading", { level: 1, name: "身体目標" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "メインナビゲーション" }).first().getByRole("link", { name: "進捗" })).toHaveAttribute("aria-current", "page");
    // Spec 15: reference information, not medical advice.
    await expect(page.getByText(/医療診断・治療・専門家の助言の代わりではありません/).first()).toBeVisible();
    await expect(past(page)).toContainText("終了した目標はまだありません");

    // Target weight is required.
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    await expect(newGoal(page)).toContainText("目標体重を入力してください。");
    expect((await viewOf(page)).active).toBeNull();

    await expect(newGoal(page)).toContainText("体重 72 kg・体脂肪率 20 %");
    await newGoal(page).getByLabel("目標体重").fill("68");
    await newGoal(page).getByLabel("目標体脂肪率(任意)").fill("15");
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();

    await expect(active(page)).toContainText("目標 68 kg");
    const weight = active(page).getByTestId("goal-series-weight");
    await expect(weight.getByTestId("goal-start")).toHaveText("72 kg");
    await expect(weight.getByTestId("goal-current")).toHaveText("72 kg");
    await expect(weight.getByTestId("goal-target")).toHaveText("68 kg");
    await expect(weight.getByTestId("goal-to-target")).toHaveText("-4 kg");
    await expect(weight.getByTestId("goal-since-start")).toHaveText("±0 kg");
    const bodyFat = active(page).getByTestId("goal-series-body-fat");
    await expect(bodyFat.getByTestId("goal-to-target")).toHaveText("-5 %");
    await expect(active(page)).toContainText("期限なし");

    // Spec 17.3: no second active goal until this one is ended; its card is not shown meanwhile (FIX-28).
    await expect(page.getByLabel("目標体重")).toHaveCount(0);
    await expect(newGoal(page)).toHaveCount(0);

    // A corrected body composition record moves Current and the differences (spec 17.3).
    expect((await putRecord(page, today, { weightKg: 70.5, bodyFatPercent: 19, version: 1 })).status()).toBe(200);
    await page.goto("/progress");
    await expect(panel(page).getByTestId("goal-series-weight").getByTestId("goal-to-target")).toHaveText("-2.5 kg");
    await panel(page).getByRole("link", { name: "目標を見る" }).click();
    await expect(weight.getByTestId("goal-current")).toHaveText("70.5 kg");
    await expect(weight.getByTestId("goal-since-start")).toHaveText("-1.5 kg");

    // End as Achieved (after confirming); the form comes back and the goal is history.
    await active(page).getByRole("button", { name: "達成として終了" }).click();
    const dialog = page.getByRole("dialog", { name: "目標を達成として終了しますか" });
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toBeHidden();
    expect((await viewOf(page)).active).not.toBeNull();
    await active(page).getByRole("button", { name: "達成として終了" }).click();
    await dialog.getByRole("button", { name: "達成として終了" }).click();
    await expect(past(page).getByRole("listitem")).toHaveCount(1);
    await expect(past(page)).toContainText("達成");
    await expect(past(page)).toContainText("目標 68 kg");
    await expect(page.getByRole("heading", { name: "進行中の目標はありません" })).toBeVisible();

    // A second goal, ended as Cancelled.
    await newGoal(page).getByLabel("目標体重").fill("66");
    await newGoal(page).getByLabel("達成期限(任意)").fill("2099-12-31");
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    await expect(active(page)).toContainText("目標 66 kg");
    await expect(active(page)).toContainText(/2099.*あと/);
    await active(page).getByRole("button", { name: "中止する" }).click();
    await page.getByRole("dialog", { name: "目標を中止しますか" }).getByRole("button", { name: "中止する" }).click();
    await expect(past(page).getByRole("listitem")).toHaveCount(2);
    await expect(past(page).getByRole("listitem").first()).toContainText("中止");
    expect((await viewOf(page)).past.map((goal) => goal.status)).toEqual(["cancelled", "achieved"]);
  });

  test("starts without a 体組成 record, and a past 達成期限 is refused next to the input", async ({ page }) => {
    await signIn(page.context());
    await page.goto("/progress/goals");
    await expect(newGoal(page)).toContainText("体組成の記録がないため、開始値なしで始まります。");
    await newGoal(page).getByLabel("目標体重").fill("60");
    await newGoal(page).getByLabel("達成期限(任意)").fill("2000-01-01");
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    await expect(newGoal(page)).toContainText("達成期限は今日以降の日付にしてください。");
    expect((await viewOf(page)).active).toBeNull();

    await newGoal(page).getByLabel("達成期限(任意)").fill("");
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    await expect(active(page).getByTestId("goal-series-weight").getByTestId("goal-start")).toHaveText("記録なし");
    await expect(active(page).getByTestId("goal-series-weight").getByTestId("goal-since-start")).toHaveText("—");
  });

  test("a goal started in another tab after the screen loaded is refused, and the screen shows it", async ({ page }) => {
    await signIn(page.context());
    await page.goto("/progress/goals");
    await expect(newGoal(page).getByLabel("目標体重")).toBeVisible();
    expect((await startGoal(page, { targetWeightKg: 80 })).status()).toBe(201);

    await newGoal(page).getByLabel("目標体重").fill("68");
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    const refused = page.getByRole("alert").filter({ hasText: "進行中の目標があるため" });
    await expect(refused).toBeVisible();
    await expect(active(page)).toContainText("目標 80 kg");
    expect((await viewOf(page)).active).toMatchObject({ targetWeightKg: 80 });

    // After ending that goal, the kept input starts the goal without retyping it.
    await active(page).getByRole("button", { name: "中止する" }).click();
    await page.getByRole("dialog", { name: "目標を中止しますか" }).getByRole("button", { name: "中止する" }).click();
    await expect(newGoal(page).getByLabel("目標体重")).toHaveValue("68");
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    await expect(active(page)).toContainText("目標 68 kg");
    await expect(refused).toBeHidden();
    expect((await viewOf(page)).active).toMatchObject({ targetWeightKg: 68 });
  });

  test("a refused start can be discarded from the notice", async ({ page }) => {
    await signIn(page.context());
    await page.goto("/progress/goals");
    await expect(newGoal(page).getByLabel("目標体重")).toBeVisible();
    expect((await startGoal(page, { targetWeightKg: 80 })).status()).toBe(201);
    await newGoal(page).getByLabel("目標体重").fill("68");
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    const refused = page.getByRole("alert").filter({ hasText: "進行中の目標があるため" });
    await refused.getByRole("button", { name: "破棄" }).click();
    await expect(refused).toBeHidden();
    await expect(page.getByText(/未送信の変更が/)).toHaveCount(0);
  });

  test("a goal ended in another tab: ending it again is a conflict that re-reads the goal", async ({ page }) => {
    await signIn(page.context());
    const goal = (await (await startGoal(page, { targetWeightKg: 68 })).json()) as Goal;
    await page.goto("/progress/goals");
    await expect(active(page)).toContainText("目標 68 kg");
    expect((await endGoal(page, goal.id, { version: 1, status: "cancelled" })).status()).toBe(200);

    await active(page).getByRole("button", { name: "達成として終了" }).click();
    await page.getByRole("dialog", { name: "目標を達成として終了しますか" }).getByRole("button", { name: "達成として終了" }).click();
    const notice = page.getByRole("alert").filter({ hasText: "終了していません" });
    await expect(notice).toBeVisible();
    await expect(page.getByRole("heading", { name: "進行中の目標はありません" })).toBeVisible();
    await expect(past(page).getByRole("listitem").first()).toContainText("中止");
    expect((await viewOf(page)).past).toMatchObject([{ status: "cancelled" }]);
    // Discarding the refused ending leaves nothing unsent.
    await notice.getByRole("button", { name: "破棄" }).click();
    await expect(notice).toBeHidden();
  });

  test.describe("mobile (390px)", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("tap targets, focus outlines, no horizontal scroll, and the start button within thumb reach", async ({ page }) => {
      await signIn(page.context());
      await page.goto("/progress/goals");
      const submit = newGoal(page).getByRole("button", { name: "目標を始める" });
      const controls = [
        page.getByRole("link", { name: "進捗へ戻る" }),
        newGoal(page).getByLabel("目標体重"),
        newGoal(page).getByLabel("目標体脂肪率(任意)"),
        newGoal(page).getByLabel("達成期限(任意)"),
        submit,
      ];
      for (const control of controls) {
        const box = await control.boundingBox();
        expect(box!.height, await control.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
        await control.focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await expect(control).toBeFocused();
        const outline = await control.evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`);
        expect(outline).not.toMatch(/^none|\b0px$/);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

      // While the form is on screen, its start button sits in the lower part, above the bottom navigation.
      await newGoal(page).getByLabel("目標体重").focus();
      await page.evaluate(() => window.scrollTo(0, 0));
      await newGoal(page).getByLabel("目標体重").scrollIntoViewIfNeeded();
      const box = (await submit.boundingBox())!;
      const nav = (await page.getByRole("navigation", { name: "メインナビゲーション" }).last().boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
      expect(box.y).toBeGreaterThan(844 / 2);
    });
  });
});

test.describe("期限までの日数 across midnight (page.clock, a day other than the run's)", () => {
  // The device's zone differs from the owner's (Asia/Tokyo): a count taken in the device's zone stays on the old day (GAP-9).
  test.use({ timezoneId: "UTC" });

  /**
   * The browser clock is set to the day before the deadline (owner's zone
   * Asia/Tokyo), 30 seconds before midnight; the API's today stays the run's.
   * Left open, the Deadline must count from the browser's new day, not the
   * server's today the goal view came with.
   */
  async function goalDueIn(page: Page, days: number) {
    const { today } = await viewOf(page);
    const deadline = addDays(today, days);
    expect((await startGoal(page, { targetWeightKg: 68, deadline })).status()).toBe(201);
    await page.clock.install({ time: new Date(`${addDays(deadline, -1)}T23:59:30+09:00`) });
  }

  test("/progress/goals: あと 1 日 becomes 今日まで", async ({ page }) => {
    await signIn(page.context());
    await goalDueIn(page, 30);
    await page.goto("/progress/goals");
    const deadline = active(page).getByTestId("goal-deadline");
    await expect(deadline).toHaveText(/あと 1 日/);
    await expect(deadline).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(deadline).toHaveText(/今日まで/);
    await expect(deadline).toBeVisible();
  });

  test("/today (compact panel): あと 1 日 becomes 今日まで", async ({ page }) => {
    await signIn(page.context());
    await goalDueIn(page, 45);
    await page.goto("/today");
    const deadline = panel(page).getByTestId("goal-deadline");
    await expect(deadline).toHaveText(/あと 1 日/);
    await expect(deadline).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(deadline).toHaveText(/今日まで/);
    await expect(deadline).toBeVisible();
  });

  test("/progress (full panel): あと 1 日 becomes 今日まで", async ({ page }) => {
    await signIn(page.context());
    await goalDueIn(page, 20);
    await page.goto("/progress");
    const deadline = panel(page).getByTestId("goal-deadline");
    await expect(deadline).toHaveText(/あと 1 日/);
    await expect(deadline).toBeVisible();
    await page.clock.fastForward(90_000);
    await expect(deadline).toHaveText(/今日まで/);
    await expect(deadline).toBeVisible();
  });
});

test.describe("目標作成フォームの達成期限 across midnight (page.clock, a day other than the run's)", () => {
  // The device's zone differs from the owner's (Asia/Tokyo), so the form's today must be the owner's.
  test.use({ timezoneId: "UTC" });

  test("left open past midnight, the deadline's min and the form's check move to the new day before anything is sent", async ({ page }) => {
    await signIn(page.context());
    // A day after the API's today, so the server itself would still accept that deadline.
    const day = addDays((await viewOf(page)).today, 50);
    await page.clock.install({ time: new Date(`${day}T23:59:30+09:00`) });
    await page.goto("/progress/goals");
    const deadline = newGoal(page).getByLabel("達成期限(任意)");
    await expect(deadline).toHaveAttribute("min", day);
    await newGoal(page).getByLabel("目標体重").fill("68");
    await deadline.fill(day);

    await page.clock.fastForward(90_000);
    await expect(deadline).toHaveAttribute("min", addDays(day, 1));

    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === API) posts.push(request.url());
    });
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    const error = newGoal(page).getByText("達成期限は今日以降の日付にしてください。");
    await expect(error).toBeVisible();
    await expect(deadline).toHaveAttribute("aria-invalid", "true");
    expect(posts).toEqual([]);
    expect((await viewOf(page)).active).toBeNull();

    // The new day itself is accepted.
    await deadline.fill(addDays(day, 1));
    await newGoal(page).getByRole("button", { name: "目標を始める" }).click();
    await expect(active(page)).toContainText("目標 68 kg");
    await expect(active(page).getByTestId("goal-deadline")).toBeVisible();
    expect((await viewOf(page)).active).toMatchObject({ targetWeightKg: 68 });
  });
});
