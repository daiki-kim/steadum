import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";
import { fixContributions } from "../visual/seed";

/**
 * Progress screen (B-041, spec 7.7, 8.2, 9.2, 11, 14) against the production build,
 * a real session and this run's database. The browser clock is pinned to a
 * past day (not the day the suite runs, lessons) and the records sit around
 * it, so the charts' points and target lines are checked at known, non-zero
 * positions on screen.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function send(page: Page, method: "post" | "patch" | "put", path: string, data: unknown) {
  const response = await page.request[method](path, { headers: headers(), data });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return response.json();
}

/** The browser's today for the chart tests: 2026-03-15 12:00 in Tokyo (the owner's default zone). */
const DAY = "2026-03-15";
const NOON = new Date(`${DAY}T12:00:00+09:00`);

type Nutrients = { calories: number; protein: number | null; fat: number; carb: number };

async function foodEntry(ownerId: string, date: string, meal: string, n: Nutrients) {
  await sql`
    INSERT INTO food_entries (owner_id, local_date, meal, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g)
    VALUES (${ownerId}, ${date}, ${meal}, 'food', 'g', 100, ${n.calories}, ${n.protein}, ${n.fat}, ${n.carb})`;
}

/** Records spread over the 30 days ending 2026-03-15, with a target change on 03-10 and an active goal. */
async function seed(page: Page, ownerId: string) {
  // Targets can only be saved for the server's today through the API, so the history is written directly.
  await sql`
    INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g)
    VALUES (${ownerId}, '2026-02-01', 1800, 90, 50, 200), (${ownerId}, '2026-03-10', 2200, 120, 60, 250)`;
  await foodEntry(ownerId, "2026-03-05", "breakfast", { calories: 600, protein: 30, fat: 20, carb: 70 });
  await foodEntry(ownerId, "2026-03-05", "dinner", { calories: 900, protein: 50, fat: 30, carb: 100 });
  await foodEntry(ownerId, "2026-03-12", "lunch", { calories: 1000, protein: 40, fat: 25, carb: 120 });
  // A food without carbs… here without protein: the day's protein is "Known values only".
  await foodEntry(ownerId, "2026-03-12", "snack", { calories: 0, protein: null, fat: 0, carb: 0 });
  await sql`
    INSERT INTO body_records (owner_id, local_date, weight_kg, body_fat_percent)
    VALUES (${ownerId}, '2026-03-01', 72, 20), (${ownerId}, '2026-03-08', 71, NULL), (${ownerId}, '2026-03-14', 70.5, 19)`;
  await send(page, "post", "/api/v1/body-goals", { targetWeightKg: 65, targetBodyFatPercent: 15 });
}

/** Where a mark sits in its plot: 0 at the bottom, 1 at the top. */
async function heightIn(plot: Locator, mark: Locator, edge: "center" | "top" = "center"): Promise<number> {
  const area = (await plot.boundingBox())!;
  const box = (await mark.boundingBox())!;
  const y = edge === "center" ? box.y + box.height / 2 : box.y;
  return (area.y + area.height - y) / area.height;
}

const nutrition = (page: Page) => page.getByTestId("nutrition-trend");
const body = (page: Page) => page.getByTestId("body-trend");

test.describe("/progress trends", () => {
  test("daily intake against the target in force that day, 判明分のみ, the table, and the choices kept in the URL", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.clock.install({ time: NOON });
    await seed(page, userId);
    await page.goto("/progress");

    const plot = page.getByTestId("nutrition-chart-plot");
    const dots = page.getByTestId("nutrition-chart-dot");
    await expect(dots).toHaveCount(2);
    // Axis 0 … 2,500 kcal (the 2,200 target included): 1,500 kcal is 60 % up, 1,000 kcal 40 %.
    const first = page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-05"]');
    await expect(first).toHaveAttribute("data-value", "1500");
    expect(await heightIn(plot, first)).toBeCloseTo(0.6, 1);
    const second = page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-12"]');
    expect(await heightIn(plot, second)).toBeCloseTo(0.4, 1);
    // Further right: 03-12 is later in the 02-14 … 03-15 axis.
    expect((await second.boundingBox())!.x).toBeGreaterThan((await first.boundingBox())!.x);

    // The line steps from 1,800 (72 %) to 2,200 (88 %) on 03-10 (spec 7.6: the target in force at the time).
    const targets = page.getByTestId("nutrition-chart-target");
    await expect(targets).toHaveCount(2);
    await expect(targets.nth(0)).toHaveAttribute("data-value", "1800");
    await expect(targets.nth(0)).toHaveAttribute("data-from", "2026-02-14");
    await expect(targets.nth(0)).toHaveAttribute("data-to", "2026-03-09");
    expect(await heightIn(plot, targets.nth(0), "top")).toBeCloseTo(0.72, 1);
    await expect(targets.nth(1)).toHaveAttribute("data-value", "2200");
    expect(await heightIn(plot, targets.nth(1), "top")).toBeCloseTo(0.88, 1);
    const step = (await targets.nth(1).boundingBox())!.x;
    expect(step).toBeGreaterThan((await first.boundingBox())!.x);
    expect(step).toBeLessThan((await second.boundingBox())!.x);

    // The same values in words and in the table (spec 14).
    await expect(page.getByTestId("nutrition-summary")).toContainText("2 日分の記録。最新は 2026/03/12(木) の 1,000 kcal(目標 2,200 kcal)。");
    await nutrition(page).getByText("数値で見る(2 日)").click();
    const row = nutrition(page).locator('tr[data-date="2026-03-05"]');
    await expect(row.locator('td[data-nutrient="calories"]')).toHaveText("1,500 kcal / 目標 1,800 kcal");
    await expect(row.locator('td[data-nutrient="proteinG"]')).toHaveText("80 g / 目標 90 g");
    await expect(nutrition(page).locator('tr[data-date="2026-03-12"] td[data-nutrient="proteinG"]')).toHaveText("40 g / 目標 120 g判明分のみ");
    await expect(row.getByRole("link")).toHaveAttribute("href", "/meals/2026-03-05");
    await expect(nutrition(page).getByText(/診断・治療・助言に代わらず、完全性や適合も保証しません/)).toBeVisible();

    // Protein: the 03-12 dot is hollow (known values only) and the caption says how many days are partial.
    await nutrition(page).getByRole("radio", { name: "たんぱく質" }).click();
    await expect(page).toHaveURL(/\/progress\?range=30d&nutrient=proteinG$/);
    await expect(page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-12"]')).toHaveAttribute("data-partial", "true");
    await expect(page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-05"]')).not.toHaveAttribute("data-partial", "true");
    await expect(page.getByTestId("nutrition-summary")).toContainText("うち 1 日は判明分のみの合計です。");
    await expect(page.getByTestId("nutrition-chart-target").nth(1)).toHaveAttribute("data-value", "120");

    // The period: 90 days, kept in the URL with the nutrient, and across a reload.
    await page.getByRole("radio", { name: "90日" }).click();
    await expect(page).toHaveURL(/\/progress\?range=90d&nutrient=proteinG$/);
    await expect(page.getByTestId("nutrition-chart").locator(".pg-chart__x span").first()).toHaveText("12月16日");
    await page.reload();
    await expect(page.getByRole("radio", { name: "90日" })).toBeChecked();
    await expect(nutrition(page).getByRole("radio", { name: "たんぱく質" })).toBeChecked();
    await expect(page.getByTestId("nutrition-chart-dot")).toHaveCount(2);
  });

  test("weight and body fat with the period's start, latest and change, and the active goal's target line", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.clock.install({ time: NOON });
    await seed(page, userId);
    await page.goto("/progress");

    await expect(page.getByTestId("body-weight-start")).toHaveText("72 kg");
    await expect(page.getByTestId("body-weight-latest")).toHaveText("70.5 kg");
    await expect(page.getByTestId("body-weight-change")).toHaveText("−1.5 kg");
    await expect(page.getByTestId("body-bodyFat-start")).toHaveText("20 %");
    await expect(page.getByTestId("body-bodyFat-change")).toHaveText("−1 %");

    // Weight: three days; the band holds 65 (the goal) … 72, so the target sits below every dot and above the bottom.
    const plot = page.getByTestId("body-weight-chart-plot");
    await expect(page.getByTestId("body-weight-chart-dot")).toHaveCount(3);
    const target = page.getByTestId("body-weight-chart-target");
    await expect(target).toHaveAttribute("data-value", "65");
    const targetAt = await heightIn(plot, target, "top");
    const firstAt = await heightIn(plot, page.locator('[data-testid="body-weight-chart-dot"][data-date="2026-03-01"]'));
    const lastAt = await heightIn(plot, page.locator('[data-testid="body-weight-chart-dot"][data-date="2026-03-14"]'));
    expect(targetAt).toBeGreaterThan(0);
    expect(targetAt).toBeLessThan(lastAt);
    expect(lastAt).toBeLessThan(firstAt);
    expect(firstAt).toBeLessThanOrEqual(1);
    // The target spans the whole period.
    const plotBox = (await plot.boundingBox())!;
    const targetBox = (await target.boundingBox())!;
    expect(targetBox.width).toBeGreaterThan(plotBox.width * 0.9);

    // Body fat: the day without it is left out, not drawn at 0.
    await expect(page.getByTestId("body-bodyFat-chart-dot")).toHaveCount(2);
    await expect(page.getByTestId("body-bodyFat-chart-target")).toHaveAttribute("data-value", "15");
    await expect(page.getByTestId("body-weight-summary")).toContainText("3 日分の記録。開始 2026/03/01(日) の 72 kg、最新 2026/03/14(土) の 70.5 kg、変化 −1.5 kg。目標は 65 kg(");
    // The line also covers days before the goal started, so the caption names its start day.
    await expect(page.getByTestId("body-weight-summary")).toContainText(/に始めた進行中の目標。線は期間全体に引いています/);
    await body(page).getByText("数値で見る(3 日)").click();
    await expect(body(page).locator('tr[data-date="2026-03-08"]')).toContainText("未記録");

    // The goal panel and the way to record.
    await expect(page.getByTestId("body-goal-panel")).toBeVisible();
    await expect(body(page).getByRole("link", { name: "体組成を記録" })).toHaveAttribute("href", "/progress/body");
  });

  test("empty trends say what to record next, and the exercise links open each exercise's progress", async ({ page }) => {
    await signIn(page.context());
    await page.goto("/progress");
    await expect(nutrition(page).getByRole("heading", { name: "この期間の食事記録はありません" })).toBeVisible();
    await expect(nutrition(page).getByRole("link", { name: "食事を記録する" })).toHaveAttribute("href", "/meals");
    await expect(body(page).getByRole("heading", { name: "この期間の体組成記録はありません" })).toBeVisible();
    await expect(body(page).getByRole("link", { name: "体組成を記録" })).toHaveAttribute("href", "/progress/body");
    const links = page.getByTestId("exercise-progress-links");
    await expect(links.getByRole("link", { name: "ワークアウトを記録する" })).toHaveAttribute("href", "/workouts");
    await expect(links.getByRole("link", { name: "すべての種目" })).toHaveAttribute("href", "/workouts/exercises");

    // A completed session puts its exercise in the list.
    const exercises = await (await page.request.get("/api/v1/exercises")).json();
    const weighted = exercises.items.find((e: { recordMode: string }) => e.recordMode === "weighted");
    const session = await send(page, "post", "/api/v1/workout-sessions", {});
    const entry = await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises`, { exerciseId: weighted.id });
    await send(page, "post", `/api/v1/workout-sessions/${session.id}/exercises/${entry.id}/sets`, { weightKg: 60, reps: 8 });
    await send(page, "patch", `/api/v1/workout-sessions/${session.id}`, { version: session.version, status: "completed" });
    await page.reload();
    const link = links.getByRole("link", { name: `${weighted.name} のプログレス` });
    await expect(link).toHaveAttribute("href", `/workouts/exercises/${weighted.id}/progress`);
    await link.click();
    await expect(page).toHaveURL(`/workouts/exercises/${weighted.id}/progress`);
  });

  test("a failed trend read offers a retry that brings the chart back", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.clock.install({ time: NOON });
    await seed(page, userId);
    let fail = true;
    await page.route("**/api/v1/food-days/trend?*", async (route) => {
      if (fail) await route.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal_error","message":"x"}}' });
      else await route.continue();
    });
    await page.goto("/progress");
    const alert = nutrition(page).getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(alert).toBeVisible({ timeout: 20_000 });
    fail = false;
    await nutrition(page).getByRole("button", { name: "再試行" }).click();
    await expect(page.getByTestId("nutrition-chart-dot")).toHaveCount(2);
    await expect(alert).toHaveCount(0);
  });

  test("a day whose foods all lack the value has no dot and reads 「データなし」, not 0 (spec 7.2)", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.clock.install({ time: NOON });
    await seed(page, userId);
    await sql`
      INSERT INTO food_entries (owner_id, local_date, meal, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g)
      VALUES (${userId}, '2026-03-13', 'lunch', 'unknown food', 'g', 100, NULL, NULL, NULL, NULL)`;
    await page.goto("/progress");
    await expect(page.getByTestId("nutrition-chart-dot")).toHaveCount(2);
    await expect(page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-13"]')).toHaveCount(0);
    // The caption counts recorded days like the table's "Show numbers (3 days)", and says which have no dot.
    await expect(page.getByTestId("nutrition-summary")).toContainText("3 日分の記録。最新は 2026/03/12(木) の 1,000 kcal");
    await expect(page.getByTestId("nutrition-summary")).toContainText("うち 1 日はカロリーがデータなし(0 ではありません)で、点を打っていません。");
    await nutrition(page).getByText("数値で見る(3 日)").click();
    const row = nutrition(page).locator('tr[data-date="2026-03-13"]');
    await expect(row.locator('td[data-nutrient="calories"]')).toHaveText("データなし / 目標 2,200 kcal");
    await expect(row).not.toContainText("判明分のみ");
  });

  test("when every recorded day of the period lacks the value: no dot, the caption and the table say 「データなし」, and another nutrient shows the known values (spec 7.2)", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.clock.install({ time: NOON });
    await sql`
      INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g)
      VALUES (${userId}, '2026-02-01', 1800, 90, 50, 200)`;
    // Two days, every food without protein (stored as NULL, as clearEntryNutrients leaves it).
    await foodEntry(userId, "2026-03-05", "breakfast", { calories: 600, protein: null, fat: 20, carb: 70 });
    await foodEntry(userId, "2026-03-05", "dinner", { calories: 900, protein: null, fat: 30, carb: 100 });
    await foodEntry(userId, "2026-03-12", "lunch", { calories: 1000, protein: null, fat: 25, carb: 120 });
    await page.goto("/progress?range=30d&nutrient=proteinG");

    await expect(nutrition(page).getByRole("radio", { name: "たんぱく質" })).toBeChecked();
    await expect(page.getByTestId("nutrition-chart-plot")).toBeVisible();
    await expect(page.getByTestId("nutrition-chart-dot")).toHaveCount(0);
    const summary = page.getByTestId("nutrition-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toHaveText("たんぱく質の推移(30日): この期間の記録はすべてたんぱく質がデータなしです(0 ではありません)。");
    await nutrition(page).getByText("数値で見る(2 日)").click();
    for (const date of ["2026-03-05", "2026-03-12"]) {
      const cell = nutrition(page).locator(`tr[data-date="${date}"] td[data-nutrient="proteinG"]`);
      await expect(cell).toBeVisible();
      await expect(cell).toHaveText("データなし / 目標 90 g");
    }

    // Calories are known on both days: its dots and the latest value come back.
    await nutrition(page).getByRole("radio", { name: "カロリー" }).click();
    await expect(page).toHaveURL(/\/progress\?range=30d&nutrient=calories$/);
    await expect(page.getByTestId("nutrition-chart-dot")).toHaveCount(2);
    await expect(page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-05"]')).toHaveAttribute("data-value", "1500");
    await expect(page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-12"]')).toHaveAttribute("data-value", "1000");
    await expect(summary).toHaveText("カロリーの推移(30日): 2 日分の記録。最新は 2026/03/12(木) の 1,000 kcal(目標 1,800 kcal)。");
    await expect(nutrition(page).locator('tr[data-date="2026-03-12"] td[data-nutrient="calories"]')).toHaveText("1,000 kcal / 目標 1,800 kcal");
  });

  test("「数値で見る」, the caption and the dots read the values rounded as the meals screen shows them: whole kcal, 0.1 g (QA-3)", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.clock.install({ time: NOON });
    await sql`
      INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g)
      VALUES (${userId}, '2026-02-01', 1800.5, 90.25, 50, 200)`;
    // Stored to the column scales (kcal 2 places, grams 3): the day's totals are 234.56 kcal, 3.825 g, 5.05 g, 55.75 g.
    await sql`
      INSERT INTO food_entries (owner_id, local_date, meal, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g)
      VALUES (${userId}, '2026-03-05', 'breakfast', 'rice', 'g', 150, 234.56, 3.825, 5.05, 55.75)`;
    await page.goto("/progress");
    await nutrition(page).getByText("数値で見る(1 日)").click();
    const row = nutrition(page).locator('tr[data-date="2026-03-05"]');
    await expect(row).toBeVisible();
    await expect(row.locator('td[data-nutrient="calories"]')).toHaveText("235 kcal / 目標 1,801 kcal");
    await expect(row.locator('td[data-nutrient="proteinG"]')).toHaveText("3.8 g / 目標 90.3 g");
    await expect(row.locator('td[data-nutrient="fatG"]')).toHaveText("5.1 g / 目標 50 g");
    await expect(row.locator('td[data-nutrient="carbG"]')).toHaveText("55.8 g / 目標 200 g");
    await expect(page.getByTestId("nutrition-summary")).toContainText("の 235 kcal(目標 1,801 kcal)");

    // Each nutrient's dot reads the same rounded value as the table in its label (the tooltip; the chart itself is
    // aria-hidden and the table is what a screen reader reads, QA-5).
    const dot = page.locator('[data-testid="nutrition-chart-dot"][data-date="2026-03-05"]');
    for (const [radio, value] of [
      ["カロリー", "235 kcal"],
      ["たんぱく質", "3.8 g"],
      ["脂質", "5.1 g"],
      ["炭水化物", "55.8 g"],
    ] as const) {
      await nutrition(page).getByRole("radio", { name: radio }).click();
      await expect(nutrition(page).getByRole("radio", { name: radio })).toBeChecked();
      await expect(dot).toHaveCount(1);
      await expect(dot).toHaveAttribute("title", `2026/03/05(木): ${value}`);
    }

    // The meals screen of that day shows the same four figures, exactly.
    await page.goto("/meals/2026-03-05");
    const day = page.getByRole("region", { name: "1日の合計" });
    for (const [key, value] of [
      ["calories", "235 kcal"],
      ["proteinG", "3.8 g"],
      ["fatG", "5.1 g"],
      ["carbG", "55.8 g"],
    ] as const) {
      const figure = day.locator(`[data-nutrient="${key}"] .ml-macro__value`);
      await expect(figure).toBeVisible();
      await expect(figure).toHaveText(value);
    }
  });

  test("a failed read of the recent exercises offers a retry that lists them", async ({ page }) => {
    await signIn(page.context());
    let fail = true;
    await page.route("**/api/v1/workout-history*", async (route) => {
      if (fail) await route.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal_error","message":"x"}}' });
      else await route.continue();
    });
    await page.goto("/progress");
    const links = page.getByTestId("exercise-progress-links");
    const alert = links.getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(alert).toBeVisible({ timeout: 20_000 });
    fail = false;
    await links.getByRole("button", { name: "再試行" }).click();
    await expect(alert).toHaveCount(0);
    await expect(links.getByRole("link", { name: "ワークアウトを記録する" })).toBeVisible();
  });

  test("in English the same values carry English words", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
    await page.clock.install({ time: NOON });
    await seed(page, userId);
    await page.goto("/progress");
    await expect(page.getByTestId("nutrition-summary")).toContainText("2 days recorded. Latest: 1,000 kcal on");
    await expect(page.getByTestId("body-weight-change")).toHaveText("−1.5 kg");
    await expect(nutrition(page).getByRole("radio", { name: "Protein" })).toBeVisible();
    await expect(nutrition(page).getByText(/not diagnosis, treatment or advice.*incomplete or unsuited/)).toBeVisible();
  });
});

/** The words of the ended-goal tests, per locale. */
const GOAL_WORDS = {
  ja: {
    view: "目標を見る",
    achieved: { open: "達成として終了", dialog: "目標を達成として終了しますか", confirm: "達成として終了" },
    cancelled: { open: "中止する", dialog: "目標を中止しますか", confirm: "中止する" },
    noGoal: "進行中の身体目標はありません",
    legendTarget: "進行中の身体目標",
    summaryTarget: /目標は .*に始めた進行中の目標/,
    summaryNewTarget: "目標は 68 kg(",
  },
  en: {
    view: "View goal",
    achieved: { open: "End as achieved", dialog: "End the goal as achieved?", confirm: "End as achieved" },
    cancelled: { open: "Cancel goal", dialog: "Cancel the goal?", confirm: "Cancel goal" },
    noGoal: "No active body goal",
    legendTarget: "Active body goal",
    summaryTarget: /Target .*the active goal started on/,
    summaryNewTarget: "Target 68 kg (",
  },
} as const;

/** Both body charts drew their dots, so an absent target line is not just a chart still loading. */
async function bodyChartsDrawn(page: Page) {
  await expect(page.getByTestId("body-weight-chart-dot")).toHaveCount(3);
  await expect(page.getByTestId("body-bodyFat-chart-dot")).toHaveCount(2);
}

// Spec 8.2-4 draws only the active body goal's target: an ended goal (達成 or 中止) leaves the
// chart, and a newer active goal is the only line (GAP-16). Each fails if the card drew past[0].
test.describe("/progress target line of an ended body goal (spec 8.2-4)", () => {
  for (const locale of ["ja", "en"] as const) {
    const words = GOAL_WORDS[locale];
    for (const status of ["achieved", "cancelled"] as const) {
      test(`a goal ended as ${status} takes its target line away and the no-goal notice shows (${locale})`, async ({ page }) => {
        const { userId } = await signIn(page.context());
        if (locale === "en") await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
        await page.clock.install({ time: NOON });
        await seed(page, userId);
        await page.goto("/progress");

        // Active: both lines are drawn, with the legend and the caption naming the goal.
        await bodyChartsDrawn(page);
        await expect(page.getByTestId("body-weight-chart-target")).toHaveAttribute("data-value", "65");
        await expect(page.getByTestId("body-bodyFat-chart-target")).toHaveAttribute("data-value", "15");
        await expect(body(page).getByText(words.noGoal)).toHaveCount(0);

        // End it on the goals screen, then come back.
        await page.getByTestId("body-goal-panel").getByRole("link", { name: words.view }).click();
        await expect(page).toHaveURL(/\/progress\/goals$/);
        await page.getByTestId("goal-active").getByRole("button", { name: words[status].open }).click();
        await page.getByRole("dialog", { name: words[status].dialog }).getByRole("button", { name: words[status].confirm }).click();
        await expect(page.getByTestId("goal-past").getByRole("listitem")).toHaveCount(1);
        await page.goBack();
        await expect(page).toHaveURL(/\/progress$/);

        // The line follows the goals query, not the trend the dots come from: wait for both.
        await bodyChartsDrawn(page);
        await expect(body(page).getByText(words.noGoal)).toBeVisible();
        await expect(page.getByTestId("body-weight-chart-target")).toHaveCount(0);
        await expect(page.getByTestId("body-bodyFat-chart-target")).toHaveCount(0);
        await expect(body(page).locator(".pg-legend__item--target")).toHaveCount(0);
        await expect(page.getByTestId("body-weight-summary")).not.toContainText(words.summaryTarget);

        // The same after a reload (not only the cache the ending updated).
        await page.reload();
        await bodyChartsDrawn(page);
        await expect(body(page).getByText(words.noGoal)).toBeVisible();
        await expect(page.getByTestId("body-weight-chart-target")).toHaveCount(0);
        await expect(page.getByTestId("body-bodyFat-chart-target")).toHaveCount(0);
        await expect(body(page).locator(".pg-legend__item--target")).toHaveCount(0);
        await expect(page.getByTestId("body-weight-summary")).not.toContainText(words.summaryTarget);
      });
    }

    test(`with an ended goal and a newer active one, only the active goal's target is drawn (${locale})`, async ({ page }) => {
      const { userId } = await signIn(page.context());
      if (locale === "en") await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
      await page.clock.install({ time: NOON });
      await seed(page, userId);
      const ended = (await (await page.request.get("/api/v1/body-goals")).json()).active as { id: string; version: number };
      await send(page, "patch", `/api/v1/body-goals/${ended.id}`, { version: ended.version, status: "achieved" });
      await send(page, "post", "/api/v1/body-goals", { targetWeightKg: 68, targetBodyFatPercent: 17 });
      await page.goto("/progress");

      await bodyChartsDrawn(page);
      const weight = page.getByTestId("body-weight-chart-target");
      await expect(weight).toHaveCount(1);
      await expect(weight).toHaveAttribute("data-value", "68");
      const bodyFat = page.getByTestId("body-bodyFat-chart-target");
      await expect(bodyFat).toHaveCount(1);
      await expect(bodyFat).toHaveAttribute("data-value", "17");
      await expect(body(page).locator(".pg-legend__item--target").first()).toHaveText(words.legendTarget);
      await expect(page.getByTestId("body-weight-summary")).toContainText(words.summaryNewTarget);
      await expect(body(page).getByText(words.noGoal)).toHaveCount(0);
    });
  }
});

test.describe("/progress when the day changes (lessons: 日付またぎ)", () => {
  test("past midnight the trends ask for the new period and the map's tab stop returns to the new today", async ({ page }) => {
    await signIn(page.context());
    const today = (await (await page.request.get("/api/v1/contributions")).json()).today as string;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    // The server's day does not move with the browser clock: once the browser reaches tomorrow,
    // the maps' answer says so, as the server's would at midnight.
    let next = false;
    await page.route("**/api/v1/contributions", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: next ? { ...json, today: tomorrow } : json });
    });
    await page.clock.install({ time: new Date(`${today}T23:59:00+09:00`) });
    await page.goto("/progress");

    const map = page.getByTestId("heatmap-workouts");
    const stop = map.locator('a[tabindex="0"]');
    await expect(stop).toHaveAttribute("data-date", today);
    await stop.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(stop).not.toHaveAttribute("data-date", today);

    next = true;
    const trend = page.waitForRequest((request) => request.url().includes(`/api/v1/food-days/trend?`) && request.url().endsWith(`to=${tomorrow}`));
    await page.clock.fastForward("02:00");
    await trend;
    await expect(stop).toHaveAttribute("data-date", tomorrow);
    await expect(map.locator(`a[data-date="${tomorrow}"]`)).toHaveAttribute("tabindex", "0");
  });
});

/** Opens both "Show numbers" tables and checks nothing spills out of the page or out of its card. */
async function expectNoOverflow(page: Page, width: number) {
  await nutrition(page).getByText("数値で見る(2 日)").click();
  await body(page).getByText("数値で見る(3 日)").click();
  await expect(nutrition(page).getByRole("table")).toBeVisible();
  await expect(body(page).getByRole("table")).toBeVisible();
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(pageWidth).toBeLessThanOrEqual(width);
  const nutritionBox = (await nutrition(page).boundingBox())!;
  const bodyBox = (await body(page).boundingBox())!;
  expect(nutritionBox.x + nutritionBox.width).toBeLessThanOrEqual(width);
  expect(bodyBox.x + bodyBox.width).toBeLessThanOrEqual(width);
  // The table scrolls inside its own box instead of widening the card.
  for (const card of [nutrition(page), body(page)]) {
    const inner = await card.evaluate((el) => ({ card: el.getBoundingClientRect().right, scroller: el.querySelector(".pg-table__scroll")!.getBoundingClientRect().right }));
    expect(inner.scroller).toBeLessThanOrEqual(inner.card);
  }
  return { nutritionBox, bodyBox };
}

test.describe("/progress on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the opened tables stay inside the cards and the page does not scroll sideways", async ({ page }) => {
    const { userId } = await signIn(page.context());
    await page.clock.install({ time: NOON });
    await seed(page, userId);
    // The maps end on the server's today; fixed to DAY so the layout does not depend on the run date (FIX-10).
    await fixContributions(page, DAY);
    await page.goto("/progress");
    await expectNoOverflow(page, 390);
  });
});

for (const width of [1024, 1280]) {
  test.describe(`/progress on a PC (${width}px)`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the maps fit the whole year without scrolling, and the opened tables stay inside their cards", async ({ page }) => {
      const { userId } = await signIn(page.context());
      await page.clock.install({ time: NOON });
      await seed(page, userId);
      // The maps end on the server's today; fixed to DAY so the layout does not depend on the run date (FIX-10).
      await fixContributions(page, DAY);
      await page.goto("/progress");
      for (const kind of ["workouts", "meals"]) {
        const scroller = page.getByTestId(`heatmap-${kind}-scroller`);
        await expect(scroller).toBeVisible();
        const scroll = await scroller.evaluate((el) => ({ width: el.clientWidth, total: el.scrollWidth }));
        expect(scroll.total).toBeLessThanOrEqual(scroll.width);
      }
      const cell = page.getByTestId("heatmap-workouts").locator("a[data-date]").first();
      const box = (await cell.boundingBox())!;
      expect(box.width).toBeLessThan(44);
      expect(box.width).toBeGreaterThanOrEqual(8);

      // Two columns: the two trends side by side, then the goal panel beside the exercise links.
      const { nutritionBox, bodyBox } = await expectNoOverflow(page, width);
      expect(bodyBox.x).toBeGreaterThan(nutritionBox.x + nutritionBox.width - 1);
      expect(bodyBox.y).toBeCloseTo(nutritionBox.y, 0);
      const goal = (await page.getByTestId("body-goal-panel").boundingBox())!;
      const links = (await page.getByTestId("exercise-progress-links").boundingBox())!;
      expect(links.x).toBeGreaterThan(goal.x + goal.width - 1);
    });
  });
}

for (const width of [390, 1024, 1280]) {
  test.describe(`/progress switches at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const locale of ["ja", "en"]) {
      test(`every option label fits its button (${locale})`, async ({ page }) => {
        const { userId } = await signIn(page.context());
        await sql`UPDATE profiles SET locale = ${locale} WHERE owner_id = ${userId}`;
        await page.goto("/progress");
        const options = page.locator(".pg-controls .ui-segment__option");
        // 4 periods and 4 nutrients.
        await expect(options).toHaveCount(8);
        const sizes = await options.evaluateAll((els) => els.map((el) => ({ label: el.textContent, client: el.clientWidth, scroll: el.scrollWidth })));
        for (const size of sizes) expect(size.scroll, `${size.label}: ${size.scroll} > ${size.client}`).toBeLessThanOrEqual(size.client);
        // No option runs into its neighbour.
        const boxes = await options.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const [a, b] = [boxes[i]!, boxes[j]!];
            const overlap = a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
            expect(overlap, `options ${i} and ${j} overlap`).toBe(false);
          }
        }
      });
    }
  });
}
