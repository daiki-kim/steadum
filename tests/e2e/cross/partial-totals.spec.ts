import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { headers, logFood, ownerToday, total as mealsTotal } from "../meals/support";
import { signIn } from "../support/login";

/**
 * Spec 5.2-2 / 7.2: a day that includes a food with no calories and no
 * protein (the common catalog may lack values; such a record keeps them as
 * null snapshots) shows the known sums of calories and protein with
 * "Known values only" on both the Today and the Meals screens, while fat and
 * carbs, known for every record, are not marked. The numbers are the
 * day's API totals, so the mark sits next to the known sum, not next to 0.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

type Totals = Record<string, { value: number; complete: boolean }>;

async function dayTotals(page: Page, date: string): Promise<Totals> {
  const response = await page.request.get(`/api/v1/food-days/${date}`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { totals: Totals }).totals;
}

const todayTotal = (page: Page, key: string) => page.getByRole("region", { name: "今日の栄養" }).locator(`[data-nutrient="${key}"]`);
const text = (value: number, key: string) =>
  new Intl.NumberFormat("ja-JP", {
    maximumFractionDigits: key === "calories" ? 0 : 1,
  }).format(value);
const unit = (key: string) => (key === "calories" ? "kcal" : "g");

async function expectTotals(scope: (key: string) => Locator, totals: Totals) {
  for (const key of ["calories", "proteinG"]) {
    await expect(scope(key)).toContainText(`${text(totals[key]!.value, key)} ${unit(key)}`);
    await expect(scope(key)).toContainText("判明分のみ");
    await expect(scope(key).locator(".ml-partial")).toBeVisible();
    await expect(scope(key)).not.toContainText("データなし");
  }
  for (const key of ["fatG", "carbG"]) {
    await expect(scope(key)).toBeVisible();
    await expect(scope(key)).toContainText(`${text(totals[key]!.value, key)} ${unit(key)}`);
    await expect(scope(key)).not.toContainText("判明分のみ");
  }
}

test("a day with a food lacking calories and たんぱく質: Today and Meals show the known sums with 「判明分のみ」, and only on those", async ({ page }) => {
  const { userId } = await signIn(page.context());
  await page.goto("/today");
  const today = await ownerToday(page);
  const target = await page.request.post("/api/v1/nutrition-targets", {
    headers: headers(),
    data: {
      calories: 2000,
      proteinPct: 24,
      fatPct: 27,
      carbPct: 49,
      version: null,
    },
  });
  expect(target.status()).toBe(201);
  await logFood(page, {
    name: "ごはん(精白米)",
    localDate: today,
    meal: "breakfast",
    quantity: 150,
  });
  await logFood(page, {
    name: "サラダチキン(プレーン)",
    localDate: today,
    meal: "lunch",
    quantity: 110,
  });
  // A food whose calories and protein are unknown (a catalog row with gaps), recorded at dinner.
  await sql`
    INSERT INTO food_entries (owner_id, local_date, meal, name_snapshot, unit_snapshot, quantity, calories, protein_g, fat_g, carb_g)
    VALUES (${userId}, ${today}, 'dinner', '成分不明の惣菜', 'g', 100, NULL, NULL, 5, 12)`;

  const totals = await dayTotals(page, today);
  expect(totals.calories).toMatchObject({ complete: false });
  expect(totals.proteinG).toMatchObject({ complete: false });
  expect(totals.fatG).toMatchObject({ complete: true });
  expect(totals.calories!.value).toBeGreaterThan(0);
  expect(totals.proteinG!.value).toBeGreaterThan(0);

  await page.reload();
  await expectTotals((key) => todayTotal(page, key), totals);
  // The share of the target is of the known part, also marked.
  await expect(todayTotal(page, "calories")).toContainText(`目標 2,000 kcal · ${Math.round((totals.calories!.value / 2000) * 100)}%`);

  await page.goto(`/meals/${today}`);
  await expectTotals((key) => mealsTotal(page, key), totals);
  // The record itself says its calories are "No data", not 0.
  const dinner = page.locator('.ml-meal[data-meal="dinner"] .ui-list-row');
  await expect(dinner).toContainText("成分不明の惣菜");
  await expect(dinner.locator(".ui-list-row__aside")).toContainText("データなし");
});
