import { readFile } from "node:fs/promises";

import type { Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { E2E_ALLOWED_EMAIL } from "../global-setup";
import { expireSessions, signIn } from "../support/login";

/**
 * Data export (B-050, spec 12.2 / 17.4) against the production build:
 * the Settings button downloads one JSON file with every section of the user's
 * data and none of the shared catalog.
 */

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

/** One row in every section the export carries. */
async function seedEverything(owner: string) {
  await sql`UPDATE profiles SET height_cm = 172.5, activity_factor = 1.55 WHERE owner_id = ${owner}`;
  const [exercise] = await sql<{ id: string }[]>`
    INSERT INTO exercises (owner_id, name, category, equipment, record_mode)
    VALUES (${owner}, '自作プレス', 'chest', 'barbell', 'weighted') RETURNING id`;
  const [catalog] = await sql<{ id: string }[]>`SELECT id FROM exercises WHERE owner_id IS NULL LIMIT 1`;
  const [template] = await sql<{ id: string }[]>`
    INSERT INTO workout_templates (owner_id, name) VALUES (${owner}, '胸の日') RETURNING id`;
  await sql`INSERT INTO workout_template_exercises (owner_id, template_id, exercise_id, position)
    VALUES (${owner}, ${template!.id}, ${catalog!.id}, 0)`;
  const [session] = await sql<{ id: string }[]>`
    INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
    VALUES (${owner}, '胸の日', 'completed', '2026-11-20T10:00:00Z', '2026-11-20T11:00:00Z') RETURNING id`;
  const [sessionExercise] = await sql<{ id: string }[]>`
    INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
    VALUES (${owner}, ${session!.id}, ${exercise!.id}, 0, '自作プレス', 'weighted', 1) RETURNING id`;
  await sql`INSERT INTO workout_sets (owner_id, session_exercise_id, position, weight_kg, reps)
    VALUES (${owner}, ${sessionExercise!.id}, 0, 62.5, 8)`;
  const [food] = await sql<{ id: string }[]>`
    INSERT INTO foods (owner_id, name, search_key, base_unit, origin, calories, calories_src, protein_g, protein_src, fat_g, fat_src, carb_g, carb_src)
    VALUES (${owner}, '自作グラノーラ', '自作ぐらのら', 'g', 'user', 420, 'user', 9, 'user', 14, 'user', 64, 'user') RETURNING id`;
  await sql`INSERT INTO food_servings (owner_id, food_id, kind, label, quantity) VALUES (${owner}, ${food!.id}, 'serving', '1杯', 40)`;
  await sql`INSERT INTO food_entries (owner_id, local_date, meal, food_id, name_snapshot, unit_snapshot, quantity, calories)
    VALUES (${owner}, '2026-11-20', 'breakfast', ${food!.id}, '自作グラノーラ', 'g', 40, 168)`;
  const [menu] = await sql<{ id: string }[]>`INSERT INTO custom_menus (owner_id, name) VALUES (${owner}, '朝ごはん') RETURNING id`;
  await sql`INSERT INTO custom_menu_items (owner_id, menu_id, food_id, quantity, position) VALUES (${owner}, ${menu!.id}, ${food!.id}, 40, 0)`;
  await sql`INSERT INTO nutrition_targets (owner_id, effective_from, calories, protein_g, fat_g, carb_g)
    VALUES (${owner}, '2026-11-01', 2200, 140, 60, 260)`;
  await sql`INSERT INTO body_records (owner_id, local_date, weight_kg) VALUES (${owner}, '2026-11-20', 70.4)`;
  await sql`INSERT INTO body_goals (owner_id, target_weight_kg, status) VALUES (${owner}, 68, 'active')`;
  return { catalogExerciseId: catalog!.id };
}

async function openSettings(page: Page) {
  await page.goto("/settings/export");
  await expect(page.getByRole("button", { name: "データをエクスポート" })).toBeVisible();
}

test("the export button downloads one JSON file with every section and no shared catalog", async ({ page, context }) => {
  const { userId } = await signIn(context);
  const { catalogExerciseId } = await seedEverything(userId);
  await openSettings(page);

  const card = page.getByTestId("data-export");
  const download = page.waitForEvent("download");
  await card.getByRole("button", { name: "データをエクスポート" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^steadum-export-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(card.getByTestId("export-status")).toHaveAttribute("data-state", "done");
  await expect(card.getByTestId("export-status")).toContainText(file.suggestedFilename());

  const data = JSON.parse(await readFile((await file.path())!, "utf8")) as Record<string, unknown>;
  // ONB-3 (schema 5): the onboarding row gained `focus`.
  // WK-6 (schema 6): a session carries its entered durationSeconds.
  // NEWS-1 (schema 7): the news read state, null until the user opens /news.
  expect(data.schemaVersion).toBe(7);
  expect(data.newsReadState).toBeNull();
  expect(Number.isNaN(Date.parse(String(data.exportedAt)))).toBe(false);
  expect(data.profile).toMatchObject({ heightCm: 172.5, activityFactor: 1.55 });
  // SEC-7 (schema 3): no display name; the account's address is this session's.
  expect(data.profile).not.toHaveProperty("displayName");
  expect(data.account).toMatchObject({ email: E2E_ALLOWED_EMAIL });
  expect(data.exercises).toEqual([expect.objectContaining({ name: "自作プレス" })]);
  // UX-2 (schema 2): one name per exercise and per session exercise, no English copy.
  expect((data.exercises as object[])[0]).not.toHaveProperty("nameEn");
  expect((data.workoutSessions as { exercises: object[] }[])[0]!.exercises[0]).not.toHaveProperty("nameEnSnapshot");
  expect(data.workoutTemplates).toEqual([expect.objectContaining({ name: "胸の日", exercises: [expect.objectContaining({ exerciseId: catalogExerciseId })] })]);
  expect(data.workoutSessions).toEqual([
    expect.objectContaining({
      name: "胸の日",
      exercises: [expect.objectContaining({ nameSnapshot: "自作プレス", sets: [expect.objectContaining({ weightKg: 62.5, reps: 8 })] })],
    }),
  ]);
  expect(data.foods).toEqual([expect.objectContaining({ name: "自作グラノーラ", servings: [expect.objectContaining({ label: "1杯" })] })]);
  expect(data.foodEntries).toEqual([expect.objectContaining({ nameSnapshot: "自作グラノーラ", calories: 168 })]);
  expect(data.customMenus).toEqual([expect.objectContaining({ name: "朝ごはん", items: [expect.objectContaining({ quantity: 40 })] })]);
  expect(data.nutritionTargets).toEqual([expect.objectContaining({ calories: 2200 })]);
  expect(data.bodyRecords).toEqual([expect.objectContaining({ weightKg: 70.4 })]);
  expect(data.bodyGoals).toEqual([expect.objectContaining({ targetWeightKg: 68, status: "active" })]);

  // The shared catalog is referenced by id only, never exported as rows.
  const [catalogCount] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM exercises WHERE owner_id IS NULL`;
  expect(catalogCount!.n).toBeGreaterThan(0);
  expect((data.exercises as { id: string }[]).some((row) => row.id === catalogExerciseId)).toBe(false);
  const [catalogFood] = await sql<{ name: string }[]>`SELECT name FROM foods WHERE owner_id IS NULL LIMIT 1`;
  expect((data.foods as { name: string }[]).some((row) => row.name === catalogFood!.name)).toBe(false);
});

test("the button shows the export in progress, and a failed export can be retried", async ({ page, context }) => {
  await signIn(context);
  await openSettings(page);
  const card = page.getByTestId("data-export");

  // In progress: the request is held until the test lets it go.
  let releaseFirst!: () => void;
  const held = new Promise<void>((resolve) => (releaseFirst = resolve));
  await page.route("**/api/v1/account/export", async (route) => {
    await held;
    await route.abort("internetdisconnected");
  });
  await card.getByRole("button", { name: "データをエクスポート" }).click();
  const busy = card.getByRole("button", { name: "エクスポートしています…" });
  await expect(busy).toBeDisabled();
  await expect(busy).toHaveAttribute("aria-busy", "true");
  await expect(card.getByTestId("export-status")).toHaveAttribute("data-state", "pending");

  // Failure: the message and a retry are shown, and the main button is usable again.
  releaseFirst();
  await expect(card.getByTestId("export-status")).toHaveAttribute("data-state", "failed");
  await expect(card.getByText("エクスポートできませんでした(通信を確認して再試行してください)。")).toBeVisible();
  await expect(card.getByRole("button", { name: "データをエクスポート" })).toBeEnabled();
  // The busy button lost the focus; it is handed back once the export settles.
  await expect(card.getByRole("button", { name: "データをエクスポート" })).toBeFocused();

  // A server error is a failure too, with its own message.
  await page.unroute("**/api/v1/account/export");
  await page.route("**/api/v1/account/export", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal_error","message":"x"}}' }),
  );
  await card.getByRole("button", { name: "再試行" }).click();
  await expect(card.getByTestId("export-status")).toHaveAttribute("data-state", "failed");
  await expect(card.getByText("エクスポートできませんでした(時間をおいて再試行してください)。")).toBeVisible();
  await expect(card.getByRole("button", { name: "データをエクスポート" })).toBeFocused();

  // Retry once the server answers: the file downloads.
  await page.unroute("**/api/v1/account/export");
  const download = page.waitForEvent("download");
  await card.getByRole("button", { name: "再試行" }).click();
  expect((await download).suggestedFilename()).toMatch(/^steadum-export-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(card.getByTestId("export-status")).toHaveAttribute("data-state", "done");
  await expect(card.getByRole("button", { name: "再試行" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "データをエクスポート" })).toBeFocused();
});

test("an expired sign-in (401) asks to sign in again and links to the login screen instead of retrying", async ({ page, context }) => {
  const { userId } = await signIn(context);
  await openSettings(page);
  const card = page.getByTestId("data-export");
  // The session times out while the screen is open: the real export route answers 401.
  await expireSessions(userId);
  const answered = page.waitForResponse("**/api/v1/account/export");

  await card.getByRole("button", { name: "データをエクスポート" }).click();
  expect((await answered).status()).toBe(401);
  await expect(card.getByTestId("export-status")).toHaveAttribute("data-state", "failed");
  await expect(
    card.getByText("ログインの有効期限が切れたため、エクスポートできませんでした。"),
  ).toBeVisible();
  // Retrying cannot get past a 401, so no retry is offered; signing in again is the way out.
  await expect(card.getByRole("button", { name: "再試行" })).toHaveCount(0);
  const signInAgain = card.getByRole("link", { name: "ログインし直す" });
  await expect(signInAgain).toHaveAttribute("href", "/login?reason=expired");
  const box = await signInAgain.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);

  await signInAgain.click();
  await expect(page).toHaveURL(/\/login\?reason=expired$/);
});

test("the export and retry buttons are 44px tap targets with a visible focus outline", async ({ page, context }) => {
  await signIn(context);
  await page.route("**/api/v1/account/export", (route) => route.abort("internetdisconnected"));
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await openSettings(page);
    const card = page.getByTestId("data-export");
    await card.getByRole("button", { name: "データをエクスポート" }).click();
    await expect(card.getByTestId("export-status")).toHaveAttribute("data-state", "failed");
    for (const control of [card.getByRole("button", { name: "データをエクスポート" }), card.getByRole("button", { name: "再試行" })]) {
      const box = await control.boundingBox();
      expect(box!.height, `${await control.textContent()} at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
      await control.focus();
      await page.keyboard.press("Shift");
      const outline = await control.evaluate((el) => {
        const style = getComputedStyle(el);
        return `${style.outlineStyle} ${style.outlineWidth}`;
      });
      expect(outline).not.toMatch(/^none|\b0px$/);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `sideways scroll at ${viewport.width}px`).toBeLessThanOrEqual(0);
  }
});
