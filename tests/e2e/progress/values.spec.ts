import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Values on Progress (GAP-4): the body goal panel's figures (spec 9.2-6), the
 * body composition card recomputed for each period (spec 8.2-1), and a body composition save
 * reaching the chart (spec 17.3-6). Production build, real session, this
 * run's database; each test signs in as its own user.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

const headers = () => ({
  origin: process.env.E2E_BASE_URL!,
  "Idempotency-Key": randomUUID(),
});

async function send(page: Page, method: "post" | "put", path: string, data: unknown) {
  const response = await page.request[method](path, {
    headers: headers(),
    data,
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function serverToday(page: Page): Promise<string> {
  const response = await page.request.get("/api/v1/body-records");
  expect(response.status()).toBe(200);
  return (await response.json()).today;
}

const panel = (page: Page) => page.getByTestId("body-goal-panel");
const body = (page: Page) => page.getByTestId("body-trend");

test("spec 9.2-6: the goal panel shows each series' 目標値, 現在値 and 目標までの差 as numbers, with the start and the change since", async ({ page }) => {
  await signIn(page.context());
  const today = await serverToday(page);
  await send(page, "put", `/api/v1/body-records/${shift(today, -10)}`, {
    weightKg: 72,
    bodyFatPercent: 20,
    version: null,
  });
  const deadline = shift(today, 30);
  await send(page, "post", "/api/v1/body-goals", {
    targetWeightKg: 65,
    targetBodyFatPercent: 15,
    deadline,
  });
  // A later record moves Current away from the start.
  await send(page, "put", `/api/v1/body-records/${shift(today, -2)}`, {
    weightKg: 70.4,
    bodyFatPercent: 18.5,
    version: null,
  });

  await page.goto("/progress");
  await expect(panel(page)).toContainText("目標 65 kg・15 %");
  const weight = panel(page).getByTestId("goal-series-weight");
  for (const series of [weight, panel(page).getByTestId("goal-series-body-fat")]) {
    for (const id of ["goal-target", "goal-current", "goal-to-target"]) await expect(series.getByTestId(id)).toBeVisible();
  }
  await expect(weight.getByTestId("goal-target")).toHaveText("65 kg");
  await expect(weight.getByTestId("goal-current")).toHaveText("70.4 kg");
  await expect(weight.getByTestId("goal-to-target")).toHaveText("-5.4 kg");
  await expect(weight.getByTestId("goal-start")).toHaveText("72 kg");
  await expect(weight.getByTestId("goal-since-start")).toHaveText("-1.6 kg");
  const fat = panel(page).getByTestId("goal-series-body-fat");
  await expect(fat.getByTestId("goal-target")).toHaveText("15 %");
  await expect(fat.getByTestId("goal-current")).toHaveText("18.5 %");
  await expect(fat.getByTestId("goal-to-target")).toHaveText("-3.5 %");
  await expect(fat.getByTestId("goal-start")).toHaveText("20 %");
  await expect(fat.getByTestId("goal-since-start")).toHaveText("-1.5 %");
  // 30 days from the day the goal was made; if the server's day turned before the panel was drawn, 29.
  const daysLeft = (Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${await serverToday(page)}T00:00:00Z`)) / 86_400_000;
  await expect(panel(page).getByTestId("goal-deadline")).toBeVisible();
  await expect(panel(page).getByTestId("goal-deadline")).toContainText(new RegExp(`\\(あと (${[...new Set([30, daysLeft])].join("|")}) 日\\)`));
  await expect(panel(page).getByRole("link", { name: "目標を見る" })).toHaveAttribute("href", "/progress/goals");
});

test("spec 17.3-6: a 体組成 saved on /progress/body is on the chart when going back to 進捗", async ({ page }) => {
  await signIn(page.context());
  const today = await serverToday(page);
  await send(page, "put", `/api/v1/body-records/${shift(today, -6)}`, {
    weightKg: 72,
    bodyFatPercent: 20,
    version: null,
  });

  await page.goto("/progress");
  await expect(page.getByTestId("body-weight-chart-dot")).toHaveCount(1);
  await expect(page.getByTestId("body-weight-latest")).toHaveText("72 kg");

  // In the app (no reload): open the record screen from the card, save, and come back.
  await body(page).getByRole("link", { name: "体組成を記録" }).click();
  await expect(page).toHaveURL("/progress/body");
  const form = page.getByTestId("body-record-form");
  const day = shift(today, -2);
  await form.getByLabel("日付").fill(day);
  await form.getByLabel("体重").fill("70.8");
  await form.getByLabel("体脂肪率(任意)").fill("18.4");
  await form.getByRole("button", { name: "記録する" }).click();
  await expect(form.getByRole("status")).toContainText("保存しました");
  await page.goBack();
  await expect(page).toHaveURL("/progress");

  await expect(page.getByTestId("body-weight-chart-dot")).toHaveCount(2);
  await expect(page.locator(`[data-testid="body-weight-chart-dot"][data-date="${day}"]`)).toHaveAttribute("data-value", "70.8");
  await expect(page.getByTestId("body-weight-latest")).toBeVisible();
  await expect(page.getByTestId("body-weight-latest")).toHaveText("70.8 kg");
  await expect(page.getByTestId("body-weight-change")).toHaveText("-1.2 kg");
  await expect(page.getByTestId("body-bodyFat-latest")).toHaveText("18.4 %");
  await expect(page.getByTestId("body-bodyFat-change")).toHaveText("-1.6 %");

  // A correction of that day (asked to confirm first) moves the point too.
  await body(page).getByRole("link", { name: "体組成を記録" }).click();
  await expect(page).toHaveURL("/progress/body");
  await form.getByLabel("日付").fill(day);
  await form.getByLabel("体重").fill("71.5");
  await form.getByRole("button", { name: "記録する" }).click();
  await page
    .getByRole("dialog", { name: /の記録を上書きしますか/ })
    .getByRole("button", { name: "上書きする" })
    .click();
  await expect(form.getByRole("status")).toContainText("保存しました");
  await page.goBack();
  await expect(page).toHaveURL("/progress");
  await expect(page.locator(`[data-testid="body-weight-chart-dot"][data-date="${day}"]`)).toHaveAttribute("data-value", "71.5");
  await expect(page.getByTestId("body-weight-latest")).toHaveText("71.5 kg");
});

test("spec 8.2-1: switching the period recomputes the 体組成 card's points, start, latest and change", async ({ page }) => {
  const { userId } = await signIn(page.context());
  // The browser's today: 2026-03-15 12:00 Tokyo, not the day the suite runs (lessons).
  await page.clock.install({ time: new Date("2026-03-15T12:00:00+09:00") });
  await sql`
    INSERT INTO body_records (owner_id, local_date, weight_kg, body_fat_percent) VALUES
      (${userId}, '2025-06-01', 80, 26),
      (${userId}, '2025-12-20', 75, 23),
      (${userId}, '2026-02-01', 73.2, 21.5),
      (${userId}, '2026-03-01', 72, 20),
      (${userId}, '2026-03-08', 71, 19),
      (${userId}, '2026-03-14', 70.5, NULL)`;
  await page.goto("/progress");

  const expectPeriod = async (p: { weightDots: number; fatDots: number; weight: [string, string, string]; fat: [string, string, string]; startDay: string }) => {
    await expect(page.getByTestId("body-weight-chart-dot")).toHaveCount(p.weightDots);
    await expect(page.getByTestId("body-bodyFat-chart-dot")).toHaveCount(p.fatDots);
    for (const id of ["body-weight-start", "body-weight-latest", "body-weight-change", "body-bodyFat-start", "body-bodyFat-latest", "body-bodyFat-change"]) {
      await expect(page.getByTestId(id)).toBeVisible();
    }
    await expect(page.getByTestId("body-weight-start")).toHaveText(p.weight[0]);
    await expect(page.getByTestId("body-weight-latest")).toHaveText(p.weight[1]);
    await expect(page.getByTestId("body-weight-change")).toHaveText(p.weight[2]);
    await expect(page.getByTestId("body-bodyFat-start")).toHaveText(p.fat[0]);
    await expect(page.getByTestId("body-bodyFat-latest")).toHaveText(p.fat[1]);
    await expect(page.getByTestId("body-bodyFat-change")).toHaveText(p.fat[2]);
    await expect(page.getByTestId("body-weight-summary")).toContainText(`開始 ${p.startDay} の ${p.weight[0]}`);
    await expect(page.getByTestId("body-weight-summary")).toContainText(`最新 2026/03/14(土) の ${p.weight[1]}`);
  };

  // 30 days (02-14 … 03-15): 03-01, 03-08, 03-14; body fat's latest is 03-08 (03-14 has none).
  await expectPeriod({
    weightDots: 3,
    fatDots: 2,
    weight: ["72 kg", "70.5 kg", "-1.5 kg"],
    fat: ["20 %", "19 %", "-1 %"],
    startDay: "2026/03/01(日)",
  });

  await page.getByRole("radio", { name: "90日" }).click();
  await expect(page).toHaveURL(/range=90d/);
  await expectPeriod({
    weightDots: 5,
    fatDots: 4,
    weight: ["75 kg", "70.5 kg", "-4.5 kg"],
    fat: ["23 %", "19 %", "-4 %"],
    startDay: "2025/12/20(土)",
  });

  await page.getByRole("radio", { name: "1年" }).click();
  await expect(page).toHaveURL(/range=1y/);
  await expectPeriod({
    weightDots: 6,
    fatDots: 5,
    weight: ["80 kg", "70.5 kg", "-9.5 kg"],
    fat: ["26 %", "19 %", "-7 %"],
    startDay: "2025/06/01(日)",
  });

  // Back to 30 days: the first values again, not the longer period's.
  await page.getByRole("radio", { name: "30日" }).click();
  await expectPeriod({
    weightDots: 3,
    fatDots: 2,
    weight: ["72 kg", "70.5 kg", "-1.5 kg"],
    fat: ["20 %", "19 %", "-1 %"],
    startDay: "2026/03/01(日)",
  });
});
