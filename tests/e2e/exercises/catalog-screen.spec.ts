import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * The exercise catalog screens (B-010U, spec 6.1) against the production
 * build, a real session and this run's database: list, search and filters,
 * create / edit / archive / restore of own exercises through the save queue,
 * every save state, the read states, the in-use lock, and both languages.
 * Each test signs in as its own user, so rows are scoped to the test.
 */

type Exercise = { id: string; name: string; version: number; recordMode: string; sideMultiplier: number; archived: boolean };

let sql: postgres.Sql;

test.beforeAll(() => {
  sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

const origin = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function createExercise(page: Page, data: Record<string, unknown> = {}): Promise<Exercise> {
  const response = await page.request.post("/api/v1/exercises", {
    headers: origin(),
    data: { name: "片手ケーブルカール", category: "arms", equipment: "cable", recordMode: "weighted", sideMultiplier: 2, ...data },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

async function rowOf(id: string): Promise<Exercise & { archived_at: Date | null }> {
  const [row] = await sql<Array<Exercise & { archived_at: Date | null }>>`
    SELECT id, name, version, record_mode AS "recordMode", side_multiplier AS "sideMultiplier", archived_at FROM exercises WHERE id = ${id}`;
  return row!;
}

/** Records `exerciseId` in a completed session of `owner`: the exercise is now in use. */
async function recordInSession(owner: string, exerciseId: string): Promise<void> {
  const [session] = await sql<Array<{ id: string }>>`
    INSERT INTO workout_sessions (owner_id, name, status, started_at, ended_at)
    VALUES (${owner}, 'Arms', 'completed', now() - interval '1 hour', now()) RETURNING id`;
  await sql`
    INSERT INTO workout_session_exercises (owner_id, session_id, exercise_id, position, name_snapshot, record_mode_snapshot, side_multiplier_snapshot)
    VALUES (${owner}, ${session!.id}, ${exerciseId}, 0, '片手ケーブルカール', 'weighted', 2)`;
}

const list = (page: Page) => page.getByRole("list", { name: "種目一覧" });
const rows = (page: Page) => list(page).getByRole("listitem");
/** The row whose name is exactly `name` ("Barbell Bench Press" is also part of "Incline Barbell Bench Press"). */
const row = (page: Page, name: string, within = list(page)) => within.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
const category = (page: Page, name: string) => page.getByRole("radiogroup", { name: "大分類" }).getByRole("radio", { name, exact: true });
const editForm = (page: Page) => page.getByRole("form", { name: /^種目「/ });
const statusOf = (form: Locator) => form.getByRole("status");
const mainNav = (page: Page) => page.getByRole("navigation", { name: "メインナビゲーション" });

async function expectTapTarget(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "rendered").not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

test.describe("exercise catalog list", () => {
  test("is reached from Workouts, stays in the Workouts area, and narrows by search, category and equipment kept in the URL", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await page.getByRole("navigation", { name: "ワークアウトのメニュー" }).getByRole("link", { name: "種目" }).click();
    await expect(page).toHaveURL(/\/workouts\/exercises$/);
    await expect(page.getByRole("heading", { level: 1, name: "種目カタログ" })).toBeVisible();
    await expect(mainNav(page).getByRole("link", { name: "ワークアウト" })).toHaveAttribute("aria-current", "page");

    await expect(row(page, "Barbell Bench Press")).toHaveCount(1);
    await expect(row(page, "Pull-Up")).toHaveCount(1);
    const total = await rows(page).count();
    await expect(page.locator(".ex-count")).toHaveText(`${total} 件`);
    // Announced once, after the list settles (not per keystroke).
    await expect(page.getByRole("status").filter({ hasText: `${total} 件` })).toHaveCount(1);

    // Search matches either language, case-insensitively.
    await page.getByLabel("種目を検索", { exact: true }).fill("BENCH");
    await expect(row(page, "Barbell Bench Press")).toHaveCount(1);
    await expect(row(page, "Pull-Up")).toHaveCount(0);

    // Nothing matches: the empty state says what to do next.
    await category(page, "背中").click();
    await expect(page.getByRole("heading", { name: "条件に合う種目はありません" })).toBeVisible();
    await expect(page.getByRole("link", { name: "種目を作成" }).last()).toBeVisible();
    await page.getByRole("button", { name: "絞り込みを解除" }).click();
    await expect(page.getByLabel("種目を検索", { exact: true })).toHaveValue("");
    await expect(rows(page)).toHaveCount(total);

    await category(page, "胸").click();
    await page.getByLabel("器具", { exact: true }).selectOption({ label: "ダンベル" });
    await expect(row(page, "Barbell Bench Press")).toHaveCount(0);
    const names = await rows(page).locator(".ui-list-row__title").allTextContents();
    expect(names.length).toBeGreaterThan(0);
    expect(names).toContain("Dumbbell Bench Press");
    expect(names).not.toContain("Barbell Bench Press");
    await expect(page).toHaveURL(/category=chest/);
    await expect(page).toHaveURL(/equipment=dumbbell/);

    // A reload keeps the filters (DESIGN.md: the URL names what is shown).
    await page.reload();
    await expect(category(page, "胸")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByLabel("器具", { exact: true })).toHaveValue("dumbbell");
    await expect(rows(page).locator(".ui-list-row__title")).toHaveText(names);

    await expectTapTarget(category(page, "胸"));
    await expectTapTarget(page.getByLabel("器具", { exact: true }));
    await expectTapTarget(page.getByLabel("種目を検索", { exact: true }));
    await expectTapTarget(rows(page).first().getByRole("link"));
  });

  test("shows loading, then unavailable with a retry that loads the list", async ({ page, context }) => {
    await signIn(context);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/exercises?*", async (route) => {
      await held;
      await route.abort("internetdisconnected");
    });
    await page.goto("/workouts/exercises");
    await expect(page.getByRole("status").filter({ hasText: "読み込み中" })).toBeVisible();
    release();
    const unavailable = page.getByRole("alert").filter({ hasText: "通信できなかったため、内容を表示できませんでした。" });
    await expect(unavailable).toBeVisible();
    await expect(unavailable.getByRole("heading", { name: "表示できません" })).toBeVisible();

    await page.unrouteAll();
    await unavailable.getByRole("button", { name: "再試行" }).click();
    await expect(row(page, "Barbell Bench Press")).toHaveCount(1);
    await expect(unavailable).toHaveCount(0);
  });

  test("keyboard focus on a muscle tag and a row draws the outline ring", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/exercises");
    const firstRow = rows(page).first().getByRole("link");
    await expect(firstRow).toBeVisible();
    await page.getByLabel("器具", { exact: true }).focus();
    // Tab past the archived switch onto the first row.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(firstRow).toBeFocused();
    expect(await firstRow.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");

    await page.goto("/workouts/exercises/new");
    const tag = page.getByRole("checkbox", { name: "大胸筋", exact: true });
    await page.getByRole("radio", { name: "×2 片側入力" }).focus();
    await page.keyboard.press("Tab");
    await expect(tag).toBeFocused();
    const pill = page.locator(".ui-chip").filter({ has: tag });
    expect(await pill.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
    await expectTapTarget(pill);
  });
});

test.describe("own exercises", () => {
  test("create: validation error, editing, saving, saved, then the new exercise opens and is listed as 自作", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/workouts/exercises");
    await page.getByRole("link", { name: "種目を作成" }).first().click();
    await expect(page).toHaveURL(/\/workouts\/exercises\/new$/);
    const form = page.getByRole("form", { name: "新しい種目" });

    // Nothing filled in: field errors next to each input, nothing sent.
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "validationError");
    await expect(statusOf(form)).toContainText("入力内容を確認してください");
    await expect(form.getByText("名称を入力してください。")).toBeVisible();
    await expect(form.getByText("大分類を選んでください。")).toBeVisible();
    await expect(form.getByText("器具を選んでください。")).toBeVisible();
    await expect(form.getByLabel("名称")).toHaveAttribute("aria-invalid", "true");

    await form.getByLabel("名称").fill("片手ケーブルカール");
    await expect(statusOf(form)).toHaveAttribute("data-state", "editing");
    await form.getByLabel("大分類").selectOption({ label: "腕" });
    await form.getByLabel("器具").selectOption({ label: "ケーブル" });
    await form.getByRole("radio", { name: "×2 片側入力" }).click();
    await form.getByRole("checkbox", { name: "上腕二頭筋" }).check();

    // Hold the request to observe the saving state.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/exercises", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saving");
    await expect(statusOf(form)).toContainText("保存中");
    release();

    await expect(page).toHaveURL(/\/workouts\/exercises\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name: "片手ケーブルカール" })).toBeVisible();
    await expect(page.getByRole("region", { name: "通知" })).toContainText("「片手ケーブルカール」を作成しました");
    const [created] = await sql<Array<{ id: string; name: string; side_multiplier: number; muscle_tags: string[] }>>`
      SELECT id, name, side_multiplier, muscle_tags FROM exercises WHERE owner_id = ${userId}`;
    expect(created).toMatchObject({ name: "片手ケーブルカール", side_multiplier: 2, muscle_tags: ["biceps-brachii"] });
    expect(page.url()).toContain(created!.id);
    await expect(editForm(page).getByRole("radio", { name: "×2 片側入力" })).toHaveAttribute("aria-checked", "true");

    await page.getByRole("link", { name: "種目カタログへ戻る" }).click();
    await page.getByLabel("種目を検索", { exact: true }).fill("片手ケーブル");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("自作");
    await expect(rows(page).first()).toContainText("左右 ×2");
  });

  test("edit: a network failure keeps the input, and the retry saves it once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const mine = await createExercise(page);
    await page.goto(`/workouts/exercises/${mine.id}`);
    const form = editForm(page);
    await expect(form.getByLabel("名称")).toHaveValue("片手ケーブルカール");
    await expect(statusOf(form)).toHaveAttribute("data-state", "idle");
    await form.getByLabel("名称").fill("片手ケーブルカール(改)");

    await page.route(`**/api/v1/exercises/${mine.id}`, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue()));
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "networkError");
    await expect(statusOf(form)).toContainText("通信できず保存できませんでした(入力は保持しています)");
    await expect(form.getByLabel("名称")).toHaveValue("片手ケーブルカール(改)");
    await expect(page.getByRole("region", { name: /未送信の変更が 1 件あります/ })).toBeVisible();
    expect((await rowOf(mine.id)).version).toBe(1);

    // The retry is held on its way to observe the retrying state.
    await page.unrouteAll();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/v1/exercises/${mine.id}`, async (route) => {
      if (route.request().method() === "PATCH") await held;
      await route.continue();
    });
    await statusOf(form).getByRole("button", { name: /を再試行$/ }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "retrying");
    await expect(statusOf(form)).toContainText("再試行中");
    release();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saved");
    await expect(statusOf(form)).toContainText("保存しました");
    expect(await rowOf(mine.id)).toMatchObject({ name: "片手ケーブルカール(改)", version: 2 });
    await expect(page.getByRole("heading", { level: 1, name: "片手ケーブルカール(改)" })).toBeVisible();
  });

  test("edit: a change made elsewhere is a conflict showing latest vs mine, and keeping mine saves it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const mine = await createExercise(page);
    await page.goto(`/workouts/exercises/${mine.id}`);
    const form = editForm(page);
    await expect(form.getByLabel("名称")).toHaveValue("片手ケーブルカール");

    const other = await page.request.patch(`/api/v1/exercises/${mine.id}`, { headers: origin(), data: { version: 1, name: "別端末の名前" } });
    expect(other.status()).toBe(200);

    await form.getByLabel("名称").fill("自分の名前");
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "conflict");
    const conflict = form.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("別端末の名前");
    await expect(conflict).toContainText("自分の名前");
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saved");
    expect(await rowOf(mine.id)).toMatchObject({ name: "自分の名前", version: 3 });
  });

  test("archive asks first (Escape cancels), hides it from the list, and restore brings it back", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const mine = await createExercise(page, { name: "アーカイブ用カール" });
    await page.goto(`/workouts/exercises/${mine.id}`);
    const archiveButton = page.getByRole("button", { name: "アーカイブ", exact: true });

    await archiveButton.click();
    const dialog = page.getByRole("dialog", { name: "「アーカイブ用カール」をアーカイブしますか" });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "実行してよいか確認してください" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(archiveButton).toBeFocused();
    expect((await rowOf(mine.id)).archived_at).toBeNull();

    await archiveButton.click();
    await dialog.getByRole("button", { name: "アーカイブする" }).click();
    await expect(page.getByText("種目の選択肢には出ません")).toBeVisible();
    await expect(page.getByText("アーカイブ済み", { exact: true })).toBeVisible();
    expect((await rowOf(mine.id)).archived_at).not.toBeNull();

    await page.goto("/workouts/exercises?q=アーカイブ用");
    await expect(page.getByRole("heading", { name: "条件に合う種目はありません" })).toBeVisible();
    await page.getByLabel("アーカイブ済みも表示").check();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("アーカイブ済み");
    await rows(page).first().getByRole("link").click();

    await page.getByRole("button", { name: "アーカイブを解除" }).click();
    await expect(page.getByRole("button", { name: "アーカイブ", exact: true })).toBeVisible();
    expect((await rowOf(mine.id)).archived_at).toBeNull();
  });

  test("archive conflict: shows the latest state; using it drops the archive, keeping mine archives on top of it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const mine = await createExercise(page, { name: "競合カール" });
    await page.goto(`/workouts/exercises/${mine.id}`);
    const archiveCard = page.getByRole("region", { name: "アーカイブ" });
    await expect(archiveCard.getByRole("button", { name: "アーカイブ", exact: true })).toBeVisible();

    // Changed elsewhere after the screen was read.
    expect((await page.request.patch(`/api/v1/exercises/${mine.id}`, { headers: origin(), data: { version: 1, name: "競合カール2" } })).status()).toBe(200);
    await archiveCard.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    await expect(statusOf(archiveCard)).toHaveAttribute("data-state", "conflict");
    const conflict = archiveCard.getByRole("group", { name: /種目のアーカイブはほかの操作で更新されました/ });
    await expect(conflict).toContainText("アーカイブされていない");
    await expect(conflict).toContainText("アーカイブする");

    // Use the latest: nothing is archived and the screen re-reads the exercise.
    await conflict.getByRole("button", { name: "最新の値を使う" }).click();
    await expect(conflict).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "競合カール2" })).toBeVisible();
    expect(await rowOf(mine.id)).toMatchObject({ archived_at: null, version: 2 });

    // Again, and keep mine: archived on top of the latest version.
    expect((await page.request.patch(`/api/v1/exercises/${mine.id}`, { headers: origin(), data: { version: 2, name: "競合カール3" } })).status()).toBe(200);
    await archiveCard.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    await expect(conflict).toBeVisible();
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(page.getByText("種目の選択肢には出ません")).toBeVisible();
    const archived = await rowOf(mine.id);
    expect(archived.archived_at).not.toBeNull();
    expect(archived).toMatchObject({ name: "競合カール3", version: 4 });
  });

  test("archive and restore keep the action through a network failure and the retry applies it once", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const mine = await createExercise(page, { name: "通信カール" });
    await page.goto(`/workouts/exercises/${mine.id}`);
    const archiveCard = page.getByRole("region", { name: "アーカイブ" });
    const cut = (route: import("@playwright/test").Route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue());

    await page.route(`**/api/v1/exercises/${mine.id}`, cut);
    await archiveCard.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    await expect(statusOf(archiveCard)).toHaveAttribute("data-state", "networkError");
    await expect(page.getByRole("region", { name: /未送信の変更が 1 件あります/ })).toContainText("種目のアーカイブ");
    expect((await rowOf(mine.id)).archived_at).toBeNull();
    await page.unrouteAll();
    await statusOf(archiveCard).getByRole("button", { name: "種目のアーカイブを再試行" }).click();
    await expect(page.getByText("種目の選択肢には出ません")).toBeVisible();
    expect(await rowOf(mine.id)).toMatchObject({ version: 2 });
    expect((await rowOf(mine.id)).archived_at).not.toBeNull();

    await page.route(`**/api/v1/exercises/${mine.id}`, cut);
    await archiveCard.getByRole("button", { name: "アーカイブを解除" }).click();
    await expect(statusOf(archiveCard)).toHaveAttribute("data-state", "networkError");
    expect((await rowOf(mine.id)).archived_at).not.toBeNull();
    await page.unrouteAll();
    await statusOf(archiveCard).getByRole("button", { name: "種目のアーカイブ解除を再試行" }).click();
    await expect(archiveCard.getByRole("button", { name: "アーカイブ", exact: true })).toBeVisible();
    expect(await rowOf(mine.id)).toMatchObject({ archived_at: null, version: 3 });
  });

  test("an exercise in use locks record mode and side multiplier with the reason, also when it became used after the form opened", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await page.goto("/workouts");
    const used = await createExercise(page, { name: "記録済みカール" });
    await recordInSession(userId, used.id);
    await page.goto(`/workouts/exercises/${used.id}`);
    const form = editForm(page);
    await expect(form.getByText("記録形式と左右倍率は変更できません")).toBeVisible();
    await expect(form.getByRole("radio", { name: "自重" })).toBeDisabled();
    await expect(form.getByRole("radio", { name: "×1 通常" })).toBeDisabled();
    await expect(form.getByRole("radio", { name: "×2 片側入力" })).toHaveAttribute("aria-checked", "true");
    // The rest stays editable.
    await form.getByLabel("名称").fill("記録済みカール(改)");
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saved");
    expect(await rowOf(used.id)).toMatchObject({ name: "記録済みカール(改)", recordMode: "weighted", sideMultiplier: 2 });

    // Opened while unused; recorded meanwhile: the API refuses, the form says why and locks.
    const later = await createExercise(page, { name: "あとで記録" });
    await page.goto(`/workouts/exercises/${later.id}`);
    await expect(form.getByRole("radio", { name: "自重" })).toBeEnabled();
    await recordInSession(userId, later.id);
    // The name and the record mode change together; the API refuses the record mode.
    await form.getByLabel("名称").fill("あとで記録(改)");
    await form.getByRole("radio", { name: "自重" }).click();
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(form.getByText("記録に使われているため変更できません。")).toBeVisible();
    await expect(form.getByText("記録形式と左右倍率は変更できません")).toBeVisible();
    await expect(form.getByRole("radio", { name: "自重" })).toBeDisabled();
    await expect(form.getByRole("radio", { name: "通常重量" })).toHaveAttribute("aria-checked", "true");
    expect(await rowOf(later.id)).toMatchObject({ name: "あとで記録", version: 1 });
    // The lock reverted the record mode in the draft: the rest of the edit is an unsent change.
    await expect(statusOf(form)).toHaveAttribute("data-state", "editing");
    // Saving again without retyping anything sends it, with the stored record mode.
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "saved");
    await expect(form.getByText("記録に使われているため変更できません。")).toHaveCount(0);
    expect(await rowOf(later.id)).toMatchObject({ name: "あとで記録(改)", recordMode: "weighted", version: 2 });
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the list starts on the first screen with filters folded, and create is within thumb reach", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/exercises");
    await expect(row(page, "Barbell Bench Press")).toHaveCount(1);
    const radios = page.getByRole("radiogroup", { name: "大分類" });
    await expect(radios).toBeHidden();
    const firstRow = rows(page).first();
    expect((await firstRow.boundingBox())!.y).toBeLessThan(844);

    const create = page.getByRole("link", { name: "種目を作成" }).first();
    const box = (await create.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(844 - 160);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    await expectTapTarget(create);

    const toggle = page.getByRole("button", { name: "絞り込み" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await category(page, "背中").click();
    await expect(row(page, "Pull-Up")).toHaveCount(1);
    await toggle.click();
    await expect(radios).toBeHidden();
    await expect(page.getByRole("button", { name: "絞り込み(1)" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("filters in the URL start open; the last row clears the floating create button", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/exercises?category=back");
    await expect(page.getByRole("button", { name: "絞り込み(1)" })).toHaveAttribute("aria-expanded", "true");
    await expect(category(page, "背中")).toHaveAttribute("aria-checked", "true");
    await expect(row(page, "Pull-Up")).toHaveCount(1);

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = (await rows(page).last().boundingBox())!;
    const create = (await page.getByRole("link", { name: "種目を作成" }).first().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(create.y);
  });

  test("after a failed save the sticky bar stays one row and a tag reached by Tab is not hidden under it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const mine = await createExercise(page);
    await page.goto(`/workouts/exercises/${mine.id}`);
    const form = editForm(page);
    await form.getByLabel("名称").fill("片手ケーブルカール(改)");
    await page.route(`**/api/v1/exercises/${mine.id}`, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue()));
    await form.getByRole("button", { name: "変更を保存" }).click();
    await expect(statusOf(form)).toHaveAttribute("data-state", "networkError");

    const bar = page.locator(".ui-submit-bar");
    await expect(bar).toContainText("通信できず保存できませんでした");
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(80);
    // The reason and the retry button are in the form, not in the bar.
    await expect(bar.getByRole("button", { name: /を再試行$/ })).toHaveCount(0);
    await expect(statusOf(form).getByRole("button", { name: /を再試行$/ })).toBeVisible();

    // Put a tag right under the bar, then reach it with Tab from the tag before it.
    const target = page.getByRole("checkbox", { name: "上腕三頭筋", exact: true });
    const pill = page.locator(".ui-chip").filter({ has: target });
    await page.getByRole("checkbox", { name: "前腕屈筋群", exact: true }).focus();
    const barTop = (await bar.boundingBox())!.y;
    const pillTop = (await pill.boundingBox())!.y;
    await page.evaluate((delta) => window.scrollBy(0, delta), pillTop - (barTop + 8));
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
    const after = (await pill.boundingBox())!;
    expect(after.y + after.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
    expect(after.y).toBeGreaterThanOrEqual(56);
  });

  test("the detail screen puts archive last, below the muscle tags (UI-4), and keeps save within reach", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const mine = await createExercise(page);
    await page.goto(`/workouts/exercises/${mine.id}`);
    const archive = page.getByRole("button", { name: "アーカイブ", exact: true });
    const firstTag = page.getByRole("checkbox", { name: "大胸筋", exact: true });
    await expect(archive).toBeVisible();
    expect((await archive.boundingBox())!.y).toBeGreaterThan((await page.locator(".ui-chip").filter({ has: firstTag }).boundingBox())!.y);
    const save = page.getByRole("button", { name: "変更を保存" });
    await expect(save).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test.describe("exercise details", () => {
  test("a common exercise is read-only; an unknown id is not found", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/exercises?q=Barbell Bench Press");
    await row(page, "Barbell Bench Press").getByRole("link").click();
    await expect(page.getByRole("heading", { level: 1, name: "Barbell Bench Press" })).toBeVisible();
    await expect(page.getByText("共通の種目は編集できません")).toBeVisible();
    // The name row is the one name: there is no separate English name (UX-2).
    await expect(page.getByRole("definition").filter({ hasText: "Barbell Bench Press" })).toBeVisible();
    await expect(page.getByRole("term")).toHaveText(["名称", "大分類", "器具", "記録形式", "左右倍率", "筋肉タグ(任意)"]);
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "アーカイブ", exact: true })).toHaveCount(0);

    await page.goto(`/workouts/exercises/${randomUUID()}`);
    await expect(page.getByRole("heading", { name: "種目が見つかりません" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("link", { name: "種目カタログへ戻る" }).last()).toBeVisible();
  });

  test("in English the screens, names and vocabulary are translated", async ({ page, context }) => {
    const { userId } = await signIn(context);
    // Signed in, the UI language is the profile's (B-007).
    await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
    await page.goto("/workouts/exercises");
    await expect(page.getByRole("heading", { level: 1, name: "Exercise catalog" })).toBeVisible();
    await page.getByLabel("Search exercises", { exact: true }).fill("bench");
    await expect(row(page, "Barbell Bench Press", page.getByRole("list", { name: "Exercises" }))).toContainText("Chest · Barbell");
    await page.getByRole("radiogroup", { name: "Category" }).getByRole("radio", { name: "Back" }).click();
    await expect(page.getByRole("heading", { name: "No exercises match" })).toBeVisible();

    await page.goto("/workouts/exercises/new");
    const form = page.getByRole("form", { name: "New exercise" });
    await form.getByRole("button", { name: "Create" }).click();
    await expect(form.getByText("Enter a name.")).toBeVisible();
    await expect(statusOf(form)).toContainText("Check");
  });
});

test.describe("preset names in English only (UX-2)", () => {
  test("presets show their English name in Japanese and English, search ignores case, spaces and hyphens, and a Japanese query finds only own exercises", async ({ page, context }) => {
    const { userId } = await signIn(context);
    await createExercise(page, { name: "自作の懸垂" });
    await page.goto("/workouts/exercises");
    const search = page.getByLabel("種目を検索", { exact: true });
    await expect(row(page, "Barbell Bench Press")).toBeVisible();
    await expect(page.getByText("バーベルベンチプレス")).toHaveCount(0);

    for (const query of ["pullup", "PULL UP", "pull-up"]) {
      await search.fill(query);
      await expect(row(page, "Pull-Up")).toBeVisible();
      await expect(rows(page)).toHaveCount(1);
    }

    await search.fill("懸垂");
    await expect(row(page, "自作の懸垂")).toBeVisible();
    await expect(rows(page)).toHaveCount(1);
    // A non-Latin query with no match says presets are found by their English name (not "create your own").
    await search.fill("ベンチプレス");
    const empty = page.getByRole("heading", { name: "条件に合う種目はありません" });
    await expect(empty).toBeVisible();
    await expect(page.getByText("共通の種目は英語名で探せます", { exact: true })).toBeVisible();
    // A Latin query with no match has no line under the heading, only the next step (FIX-27).
    await search.fill("zzzz");
    await expect(empty).toBeVisible();
    await expect(page.getByText("共通の種目は英語名で探せます", { exact: true })).toHaveCount(0);
    await expect(page.locator("#main .ui-empty__description")).toHaveCount(0);
    await expect(page.locator("#main .ui-empty").getByRole("button", { name: "絞り込みを解除" })).toBeVisible();

    await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
    await page.goto("/workouts/exercises?q=bench%20press");
    const enList = page.getByRole("list", { name: "Exercises" });
    await expect(row(page, "Barbell Bench Press", enList)).toBeVisible();
    await page.getByText("Barbell Bench Press", { exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Barbell Bench Press" })).toBeVisible();
    await expect(page.getByText("English name")).toHaveCount(0);

    await page.goto("/workouts/exercises?q=%E6%87%B8%E5%9E%82%E3%81%AA%E3%81%97");
    await expect(page.getByRole("heading", { name: "No exercises match" })).toBeVisible();
    await expect(page.getByText("Shared exercises are found by their English name", { exact: true })).toBeVisible();
  });
});

test.describe("cardio in the catalog (WK-4, spec 6.1)", () => {
  test("the cardio presets are listed and filtered under 有酸素; a preset reads 有酸素 and links to its progress (WK-5)", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/exercises?category=cardio");
    await expect(category(page, "有酸素")).toHaveAttribute("aria-checked", "true");
    await expect(rows(page)).toHaveCount(3);
    for (const name of ["Cycling", "Running", "Walking"]) await expect(row(page, name)).toContainText("有酸素 · その他");
    // The category already reads 有酸素: no second 有酸素 badge.
    await expect(row(page, "Running").locator(".ui-badge")).toHaveText(["共通"]);

    await row(page, "Running").getByRole("link").click();
    await expect(page.getByRole("heading", { level: 1, name: "Running" })).toBeVisible();
    const details = page.locator(".ex-details");
    await expect(details).toContainText("大分類有酸素");
    await expect(details).toContainText("記録形式有酸素");
    // Cardio has no sides: no 左右倍率 row.
    await expect(page.getByRole("term")).toHaveText(["名称", "大分類", "器具", "記録形式", "筋肉タグ(任意)"]);
    // Its progress charts the cardio values (WK-5).
    const runningId = page.url().split("/").at(-1)!;
    await page.getByRole("link", { name: "プログレスを見る" }).click();
    await expect(page).toHaveURL(`/workouts/exercises/${runningId}/progress`);
    await expect(page.getByRole("radio", { name: "合計時間" })).toHaveAttribute("aria-checked", "true");

    // A strength exercise still links to its progress.
    await page.goto("/workouts/exercises?q=bench");
    await row(page, "Barbell Bench Press").getByRole("link").click();
    await expect(page.getByRole("heading", { level: 1, name: "Barbell Bench Press" })).toBeVisible();
    await expect(page.getByRole("link", { name: "プログレスを見る" })).toBeVisible();
  });

  test("create a cardio exercise: 有酸素 picks the cardio record format and hides the side multiplier; edit keeps it cardio with one side", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts/exercises/new");
    await page.getByLabel("名称").fill("ローイング");
    await page.getByLabel("器具").selectOption({ label: "マシン" });
    const recordMode = page.getByRole("radiogroup", { name: "記録形式" });
    const side = page.getByRole("radiogroup", { name: "左右倍率" });
    // A per-side choice first: cardio must not keep it.
    await side.getByRole("radio", { name: "×2 片側入力" }).click();
    await page.getByLabel("大分類").selectOption({ label: "有酸素" });
    await expect(recordMode.getByRole("radio", { name: "有酸素" })).toHaveAttribute("aria-checked", "true");
    await expect(side).toHaveCount(0);
    await expect(page.getByText("記録ごとに時間を記録し、距離も記録できます。")).toBeVisible();

    // The user can still pick another format: the side multiplier comes back.
    await recordMode.getByRole("radio", { name: "通常重量" }).click();
    await expect(side).toBeVisible();
    await recordMode.getByRole("radio", { name: "有酸素" }).click();
    await expect(side).toHaveCount(0);

    await page.getByRole("button", { name: "作成する" }).click();
    await expect(page).toHaveURL(/\/workouts\/exercises\/[0-9a-f-]{36}$/);
    const id = page.url().split("/").at(-1)!;
    await expect.poll(async () => rowOf(id)).toMatchObject({ name: "ローイング", recordMode: "cardio", sideMultiplier: 1 });

    await page.getByLabel("名称").fill("ローイングマシン");
    await page.getByRole("button", { name: "変更を保存" }).click();
    await expect.poll(async () => rowOf(id)).toMatchObject({ name: "ローイングマシン", recordMode: "cardio", sideMultiplier: 1 });
    await page.goto("/workouts/exercises?category=cardio");
    await expect(row(page, "ローイングマシン")).toContainText("有酸素 · マシン");
  });

  for (const width of [320, 344, 360, 390, 1280]) {
    test(`the three record formats fit the form at ${width}px in Japanese and English`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(context);
      for (const locale of ["ja", "en"] as const) {
        if (locale === "en") {
          const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
          expect((await page.request.patch("/api/v1/profile", { headers: origin(), data: { version: profile.version, locale: "en" } })).status()).toBe(200);
        }
        await page.goto("/workouts/exercises/new");
        const group = page.getByRole("radiogroup", { name: locale === "en" ? "Record mode" : "記録形式" });
        await expect(group.getByRole("radio")).toHaveText(locale === "en" ? ["Weighted", "Bodyweight", "Cardio"] : ["通常重量", "自重", "有酸素"]);
        for (const option of await group.getByRole("radio").all()) {
          expect(await option.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        }
        // One line where the three fit (Japanese from 320px, English from 390px); narrower, they wrap (FIX-29:
        // the sideways scroll hid "Cardio" at 320px en with no cue), and every option stays whole in view.
        const tops = await Promise.all((await group.getByRole("radio").all()).map(async (option) => (await option.boundingBox())!.y));
        expect(new Set(tops).size).toBe(locale === "ja" || width >= 390 ? 1 : 2);
        await group.getByRole("radio").last().click();
        await expect(group.getByRole("radio").last()).toHaveAttribute("aria-checked", "true");
        // Every option, the checked one included, lies fully inside the track, also when the category picked it.
        const fullyInside = () =>
          group.getByRole("radio").evaluateAll((options) =>
            options.every((el) => {
              const box = el.getBoundingClientRect();
              const track = el.parentElement!.getBoundingClientRect();
              return box.left >= track.left - 0.5 && box.right <= track.right + 0.5;
            }),
          );
        await expect.poll(fullyInside).toBe(true);
        await group.getByRole("radio").first().click();
        await expect.poll(fullyInside).toBe(true);
        await page.getByLabel(locale === "en" ? "Category" : "大分類").selectOption({ label: locale === "en" ? "Cardio" : "有酸素" });
        await expect(group.getByRole("radio").last()).toHaveAttribute("aria-checked", "true");
        await expect.poll(fullyInside).toBe(true);
        const groupBox = (await group.boundingBox())!;
        expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    });
  }

  test("in English the cardio category and record format read Cardio", async ({ page, context }) => {
    await signIn(context);
    const profile = (await (await page.request.get("/api/v1/profile")).json()) as { version: number };
    expect((await page.request.patch("/api/v1/profile", { headers: origin(), data: { version: profile.version, locale: "en" } })).status()).toBe(200);
    await page.goto("/workouts/exercises/new");
    await page.getByLabel("Category").selectOption({ label: "Cardio" });
    await expect(page.getByRole("radiogroup", { name: "Record mode" }).getByRole("radio", { name: "Cardio" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("Record the time of each entry, with an optional distance.")).toBeVisible();
    await page.goto("/workouts/exercises?category=cardio");
    await expect(row(page, "Running", page.getByRole("list", { name: "Exercises" }))).toContainText("Cardio · Other");
  });
});
