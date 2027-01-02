import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect } from "../fixtures";

/** Helpers of the meals screen tests (B-022). */

let sql: postgres.Sql | undefined;

function db(): postgres.Sql {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set; global-setup did not run");
  sql ??= postgres(url, { max: 2, onnotice: () => undefined });
  return sql;
}

/**
 * A target set that took effect on a past day. The API only saves sets from
 * today (B-024), so an earlier set, as if saved back then, is written directly.
 */
export async function insertTargetSet(ownerId: string, effectiveFrom: string, values: { calories: number; proteinG: number; fatG: number; carbG: number }) {
  await db()`
    INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g)
    VALUES (${ownerId}, ${effectiveFrom}, ${values.calories}, ${values.proteinG}, ${values.fatG}, ${values.carbG})`;
}

/** Profile values the target editor reads (the age for the DRIs band) or must ignore (BMR/TDEE inputs, §10). */
export async function setProfile(
  ownerId: string,
  values: { birthDate?: string | null; locale?: "ja" | "en"; heightCm?: number; bmrSex?: "male" | "female"; activityFactor?: number },
) {
  if (values.birthDate !== undefined) await db()`UPDATE profiles SET birth_date = ${values.birthDate} WHERE owner_id = ${ownerId}`;
  if (values.locale !== undefined) await db()`UPDATE profiles SET locale = ${values.locale} WHERE owner_id = ${ownerId}`;
  if (values.heightCm !== undefined) await db()`UPDATE profiles SET height_cm = ${values.heightCm} WHERE owner_id = ${ownerId}`;
  if (values.bmrSex !== undefined) await db()`UPDATE profiles SET bmr_sex = ${values.bmrSex} WHERE owner_id = ${ownerId}`;
  if (values.activityFactor !== undefined) await db()`UPDATE profiles SET activity_factor = ${values.activityFactor} WHERE owner_id = ${ownerId}`;
}

/** A 体組成 record (the latest weight BMR/TDEE use). */
export async function insertWeight(ownerId: string, localDate: string, weightKg: number) {
  await db()`INSERT INTO body_records (owner_id, local_date, weight_kg) VALUES (${ownerId}, ${localDate}, ${weightKg})`;
}

export const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

/** The signed-in owner's today (Asia/Tokyo unless the profile says otherwise). */
export async function ownerToday(page: Page): Promise<string> {
  const response = await page.request.get("/api/v1/nutrition-targets");
  expect(response.status()).toBe(200);
  return ((await response.json()) as { date: string }).date;
}

export function addDays(date: string, n: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`) + n * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** A common food's id by its Japanese name. */
export async function foodId(page: Page, name: string): Promise<string> {
  const response = await page.request.get(`/api/v1/foods?q=${encodeURIComponent(name)}`);
  const { items } = (await response.json()) as { items: { id: string; name: string }[] };
  const food = items.find((item) => item.name === name);
  if (!food) throw new Error(`no food ${name}`);
  return food.id;
}

export type Entry = { id: string; version: number; quantity: number; meal: string; localDate: string };

export async function logFood(page: Page, data: { name: string; localDate: string; meal: string; quantity: number }): Promise<Entry> {
  const response = await page.request.post("/api/v1/food-entries", {
    headers: headers(),
    data: { foodId: await foodId(page, data.name), localDate: data.localDate, meal: data.meal, quantity: data.quantity },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

export async function patchEntry(page: Page, id: string, data: Record<string, unknown>): Promise<Entry> {
  const response = await page.request.patch(`/api/v1/food-entries/${id}`, { headers: headers(), data });
  expect(response.status()).toBe(200);
  return response.json();
}

export async function readDay(page: Page, date: string) {
  const response = await page.request.get(`/api/v1/food-days/${date}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as { meals: { meal: string; entries: Entry[] }[] };
}

/** The text shown for nutrient `name` in a nutrient list (the picker's preview, an entry's details, FIX-30). */
export const nutrient = (scope: Locator, name: string) =>
  scope.locator(".fd-nutrients__item").filter({ has: scope.page().getByRole("term").filter({ hasText: new RegExp(`^${name}$`) }) }).getByRole("definition");

export const summary = (page: Page) => page.getByRole("region", { name: "1日の合計" });
/** A total in the day's summary, by nutrient key (calories, proteinG… sugarG, fiberG, saltG). */
export const total = (page: Page, key: string) => summary(page).locator(`[data-nutrient="${key}"]`);
export const meal = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
export const entryRow = (page: Page, mealName: string, food: string) => meal(page, mealName).getByRole("listitem").filter({ hasText: food });

/**
 * Makes a logged entry lack `columns` (snapshot and basis), as if it came
 * from a common food without those values (spec 7.2). The seed has no food
 * missing calories or PFC, and an own food must have them.
 */
export async function clearEntryNutrients(entryId: string, columns: readonly ("calories" | "carb_g" | "protein_g" | "fat_g")[]) {
  for (const column of columns) {
    // A missing value has no source either (FOOD-15: food_entry_*_src_has_value).
    const source = `${column.replace(/_g$/, "")}_src`;
    await db()`UPDATE food_entries SET ${db()(column)} = NULL, ${db()(`basis_${column}`)} = NULL, ${db()(source)} = NULL WHERE id = ${entryId}`;
  }
}

/** Sets the signed-in owner's time zone through `PATCH /api/v1/profile` (as the settings screen does). */
export async function setTimeZone(page: Page, timezone: string) {
  const current = await page.request.get("/api/v1/profile");
  expect(current.status()).toBe(200);
  const { version } = (await current.json()) as { version: number };
  const response = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version, timezone } });
  expect(response.status()).toBe(200);
}
