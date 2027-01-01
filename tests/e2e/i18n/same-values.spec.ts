import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { headers, logFood, ownerToday } from "../meals/support";
import { signIn } from "../support/login";

/**
 * Spec 14-6 / 17.4-2 (GAP-6): the same user, the same data, Japanese then
 * English — every calculated figure is the same number. Only the words around
 * the numbers (units, "Known values only", separators of the same value) may differ,
 * so each figure is reduced to the numbers it shows and the lists are compared.
 * The Japanese figures are checked against known values first, so an empty or
 * still-loading screen cannot make the comparison pass.
 */

const NUMBER = /[-−+]?\d[\d,]*(?:\.\d+)?/g;

/** The numbers a text shows, as plain decimal strings ("1,654 kcal/day" → ["1654"]). */
const numbersIn = (text: string) => (text.match(NUMBER) ?? []).map((n) => n.replace(/,/g, "").replace("−", "-").replace(/^\+/, ""));

/** One entry per element: its test id or nutrient, and the numbers it shows. */
async function figures(elements: Locator): Promise<string[]> {
  return elements.evaluateAll((nodes) =>
    nodes.map((node) => `${node.getAttribute("data-nutrient") ?? node.getAttribute("data-testid")}=${node.textContent ?? ""}`),
  ).then((items) => items.map((item) => {
    const [key, ...text] = item.split("=");
    return `${key}:${numbersIn(text.join("=")).join(" ")}`;
  }));
}

/** The calculated figures of each screen; dates are left out (their formats differ by language). */
const screens: { path: (today: string) => string; figures: (page: Page) => Locator; ready: (page: Page) => Locator }[] = [
  // Meals: the day's total against the target, and the intake-only nutrients.
  { path: (today) => `/meals/${today}`, figures: (page) => page.locator(".ml-summary [data-nutrient]"), ready: (page) => page.locator('.ml-summary [data-nutrient="calories"]') },
  // Today: today's nutrition and the body goal's differences.
  {
    path: () => "/today",
    figures: (page) => page.locator('.ml-summary [data-nutrient], [data-testid="body-goal-panel"] :is([data-testid="goal-current"], [data-testid="goal-to-target"], [data-testid="goal-target"])'),
    ready: (page) => page.getByTestId("body-goal-panel").getByTestId("goal-to-target").first(),
  },
  // Settings: BMR / TDEE.
  {
    path: () => "/settings/metabolism",
    figures: (page) => page.getByTestId("metabolism-section").locator('[data-testid="metabolism-bmr"], [data-testid="metabolism-tdee"]'),
    ready: (page) => page.getByTestId("metabolism-tdee"),
  },
  // Body goal: start, current, target and the differences.
  {
    path: () => "/progress/goals",
    figures: (page) =>
      page.getByTestId("goal-active").locator(':is([data-testid="goal-start"], [data-testid="goal-current"], [data-testid="goal-target"], [data-testid="goal-to-target"], [data-testid="goal-since-start"])'),
    ready: (page) => page.getByTestId("goal-active").getByTestId("goal-since-start").first(),
  },
];

async function setLocale(page: Page, locale: "ja" | "en") {
  const current = await page.request.get("/api/v1/profile");
  const { version } = (await current.json()) as { version: number };
  const res = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version, locale } });
  expect(res.status()).toBe(200);
}

test("Japanese and English show the same calculated values for the same data (spec 14-6, 17.4-2)", async ({ page, context }) => {
  test.slow();
  await signIn(context);
  await page.goto("/today");
  const today = await ownerToday(page);

  // Profile for BMR/TDEE: male, 175 cm, 30 years old on today, activity 1.55.
  const profile = await page.request.get("/api/v1/profile");
  const { version } = (await profile.json()) as { version: number };
  const birthDate = `${Number(today.slice(0, 4)) - 30}-01-01`;
  const patched = await page.request.patch("/api/v1/profile", {
    headers: headers(),
    data: { version, heightCm: 175, birthDate, bmrSex: "male", activityFactor: 1.55 },
  });
  expect(patched.status()).toBe(200);

  // A start record, then today's (current) record: the goal starts from the first.
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const putBody = async (date: string, weightKg: number, bodyFatPercent: number) => {
    const res = await page.request.put(`/api/v1/body-records/${date}`, {
      headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
      data: { weightKg, bodyFatPercent, version: null },
    });
    expect(res.status()).toBe(201);
  };
  await putBody(yesterday, 72.4, 21.6);
  const goal = await page.request.post("/api/v1/body-goals", { headers: headers(), data: { targetWeightKg: 65, targetBodyFatPercent: 15 } });
  expect(goal.status()).toBe(201);
  await putBody(today, 70.5, 19.3);
  const target = await page.request.post("/api/v1/nutrition-targets", { headers: headers(), data: { calories: 2150, proteinPct: 20, fatPct: 25, carbPct: 55, version: null } });
  expect(target.status()).toBe(201);
  await logFood(page, { name: "ごはん(精白米)", localDate: today, meal: "lunch", quantity: 155 });
  // No sugar / fiber values: those totals are "Known values only" in both languages.
  await logFood(page, { name: "サラダチキン(プレーン)", localDate: today, meal: "breakfast", quantity: 110 });

  await setLocale(page, "ja");
  const japanese: string[][] = [];
  for (const screen of screens) {
    await page.goto(screen.path(today));
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
    await expect(screen.ready(page)).toBeVisible();
    japanese.push(await figures(screen.figures(page)));
  }

  // The Japanese figures are the expected ones (so the comparison below is not of empty or unloaded screens).
  const [meals, todayScreen, settings, goals] = japanese;
  expect(meals!.find((f) => f.startsWith("calories:"))).toMatch(/^calories:[1-9]\d* 2150 \d+$/);
  expect(meals!.filter((f) => f.split(":")[1] !== "")).toHaveLength(7);
  expect(todayScreen).toEqual(expect.arrayContaining(meals!));
  // 10 × 70.5 + 6.25 × 175 − 5 × 30 + 5 = 1653.75 → 1,654; × 1.55 = 2563.3 → 2,563.
  expect(settings).toEqual(["metabolism-bmr:1654", "metabolism-tdee:2563"]);
  expect(goals).toEqual(expect.arrayContaining(["goal-to-target:-5.5", "goal-since-start:-1.9", "goal-to-target:-4.3", "goal-since-start:-2.3"]));
  expect(todayScreen).toEqual(expect.arrayContaining(["goal-to-target:-5.5"]));

  await setLocale(page, "en");
  for (const [index, screen] of screens.entries()) {
    await page.goto(screen.path(today));
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(screen.ready(page)).toBeVisible();
    await expect.poll(() => figures(screen.figures(page)), { message: screen.path(today) }).toEqual(japanese[index]);
  }
  // The words around them are English (the comparison was not of the Japanese screen again).
  await page.goto("/settings/metabolism");
  await expect(page.getByTestId("metabolism-bmr")).not.toContainText("日");
});
