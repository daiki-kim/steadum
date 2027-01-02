import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect } from "../fixtures";
import { headers, setProfile } from "../meals/support";
import { signIn } from "./login";

/** Helpers of the first-record mark tests (MOTION-3): tests/e2e/first-record.spec.ts and its visual baselines. */

let sql: postgres.Sql | undefined;
export function db(): postgres.Sql {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set; global-setup did not run");
  sql ??= postgres(url, { max: 2, onnotice: () => undefined });
  return sql;
}

export type Locale = "ja" | "en";

export const COPY = {
  ja: {
    session: "継続マップに 1 日目が入りました",
    meal: "最初の食事の記録です",
    body: "最初の体組成の記録です",
    finish: "完了する",
    breakfast: "朝食",
    addTo: "朝食に追加",
    addDialog: "食品を追加",
    search: "食品を検索",
    rice: "ごはん(精白米)",
    choose: "ごはん(精白米)を選ぶ",
    amount: "摂取量",
    weight: "体重",
    record: "記録する",
    date: "日付",
    menus: "メニューから追加",
    dinner: "夕食",
    addMenu: "夕食に追加",
  },
  en: {
    session: "Day one is on your consistency map.",
    meal: "Your first meal record.",
    body: "Your first body record.",
    finish: "Finish",
    breakfast: "Breakfast",
    addTo: "Add to Breakfast",
    addDialog: "Add food",
    search: "Search foods",
    rice: "Cooked white rice",
    choose: "Choose Cooked white rice",
    amount: "Amount",
    weight: "Weight",
    record: "Record",
    date: "Date",
    menus: "Add from a menu",
    dinner: "Dinner",
    addMenu: "Add to Dinner",
  },
} as const;

export const mark = (scope: Locator) => scope.getByTestId("first-record-mark");

export async function signedIn(page: Page, locale: Locale) {
  const me = await signIn(page.context());
  await setProfile(me.userId, { locale });
  return me;
}

/** A session in progress with one recorded working set (60 kg × 8), to complete on the session screen. */
export async function activeSession(ownerId: string, name: string) {
  const [exercise] = await db()<{ id: string }[]>`
    INSERT INTO exercises (owner_id, name, category, equipment, record_mode) VALUES (${ownerId}, 'M3 press', 'chest', 'barbell', 'weighted') RETURNING id`;
  const [session] = await db()<{ id: string }[]>`
    INSERT INTO workout_sessions (owner_id, name, status, started_at) VALUES (${ownerId}, ${name}, 'active', now() - interval '20 minutes') RETURNING id`;
  const [entry] = await db()<{ id: string }[]>`
    INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
    VALUES (${ownerId}, ${session!.id}, ${exercise!.id}, 0, 'M3 press', 'weighted', 1) RETURNING id`;
  await db()`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps) VALUES (${ownerId}, ${entry!.id}, 0, 60, 8)`;
  return session!.id;
}

/** Opens session `id`, completes it and lands on its day (client navigation). */
export async function completeSession(page: Page, locale: Locale, id: string) {
  await page.goto(`/workouts/sessions/${id}`);
  await page.getByRole("button", { name: COPY[locale].finish, exact: true }).click();
  await expect(page).toHaveURL(/\/workouts(\/\d{4}-\d{2}-\d{2})?$/);
}

export const sessionRow = (page: Page, name: string) => page.locator("#main .wk-day__list li").filter({ hasText: name });

/** Adds 150 g of rice to breakfast on the meals day through its dialog. */
export async function addRice(page: Page, locale: Locale, quantity = "150") {
  const copy = COPY[locale];
  await page.getByRole("region", { name: copy.breakfast, exact: true }).getByRole("button", { name: copy.addTo, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: copy.addDialog });
  await dialog.getByLabel(copy.search).fill(locale === "ja" ? "ごはん" : "rice");
  await dialog.getByRole("button", { name: copy.choose }).click();
  const amount = dialog.getByLabel(copy.amount, { exact: true });
  await amount.fill(quantity);
  await amount.press("Enter");
  await expect(dialog).toHaveCount(0);
}

export const entryRows = (page: Page, locale: Locale, meal: "breakfast" | "dinner" = "breakfast") =>
  page.getByRole("region", { name: COPY[locale][meal], exact: true }).locator("li.ml-entry");


/** A menu of one food (150 g of rice), to add from Today's dialog. */
export async function menuOfRice(page: Page, name: string) {
  const foods = (await (await page.request.get(`/api/v1/foods?q=${encodeURIComponent("ごはん")}`)).json()) as { items: { id: string; name: string }[] };
  const rice = foods.items.find((food) => food.name === "ごはん(精白米)")!;
  const response = await page.request.post("/api/v1/custom-menus", { headers: headers(), data: { name, items: [{ foodId: rice.id, quantity: 150 }] } });
  expect(response.status()).toBe(201);
}

/** Adds menu `name` to today's dinner from Today's own menu dialog. */
export async function addMenuFromToday(page: Page, locale: Locale, name: string, close = false) {
  await page.getByTestId("today-meals").getByRole("button", { name: COPY[locale].menus }).click();
  await addMenuInDialog(page, locale, name, close);
}

/** Adds menu `name` to dinner from the meals day's menu dialog. */
export async function addMenuFromMeals(page: Page, locale: Locale, name: string, close = false) {
  await page.getByRole("button", { name: COPY[locale].menus, exact: true }).locator("visible=true").first().click();
  await addMenuInDialog(page, locale, name, close);
}

async function addMenuInDialog(page: Page, locale: Locale, name: string, close = false) {
  const dialog = page.getByRole("dialog", { name: COPY[locale].menus });
  await dialog.getByRole("button", { name: locale === "ja" ? `「${name}」を選ぶ` : `Choose “${name}”` }).click();
  await dialog.getByRole("radio", { name: COPY[locale].dinner }).click();
  await dialog.getByRole("button", { name: COPY[locale].addMenu }).click();
  // The dialog waits for the answer; `close` leaves it while the add is still on its way.
  if (close) await dialog.getByRole("button", { name: locale === "ja" ? "閉じる" : "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** Records `weight` on the body form (today, or the form's chosen date); `scope` narrows it to one screen's part. */
export async function recordWeight(page: Page, locale: Locale, weight: string, date?: string, scope: Locator = page.locator("#main")) {
  const form = scope.getByTestId("body-record-form");
  if (date) await form.getByLabel(COPY[locale].date).fill(date);
  await form.getByLabel(COPY[locale].weight).fill(weight);
  await form.getByRole("button", { name: COPY[locale].record, exact: true }).click();
}

/**
 * Holds every non-GET request to `url` on its way until `release` (the job stays "sending" in the page's queue):
 * a save that lands after the screen that sent it was left. `reached` resolves once the first one is held.
 */
export async function holdRequests(page: Page, url: string) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let arrived!: () => void;
  const reached = new Promise<void>((resolve) => (arrived = resolve));
  await page.route(url, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    arrived();
    await held;
    await route.continue();
  });
  return { reached, release };
}

/** The widths of the lines the mark's phrase takes (its text's line boxes, top to bottom). */
export const phraseLines = (scope: Locator) =>
  mark(scope)
    .locator("p")
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = new Map<number, number>();
      for (const rect of range.getClientRects()) {
        const top = Math.round(rect.top);
        lines.set(top, (lines.get(top) ?? 0) + rect.width);
      }
      return [...lines.entries()].sort(([a], [b]) => a - b).map(([, width]) => width);
    });
