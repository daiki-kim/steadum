import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Workout template screens (B-011U, spec 6.3) against the production build, a
 * real session and this run's database: list / create / edit (name, note,
 * exercises added with the exercise picker, removed and moved) / archive,
 * through the save queue (B-006). Each test signs in as its own user.
 */

const BENCH = "Barbell Bench Press";
const CROSS = "Cable Crossover";
const DUMBBELL = "Dumbbell Bench Press";

type Template = { id: string; name: string; note: string; archived: boolean; version: number; exercises: { exerciseId: string; name: string }[] };

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

async function exerciseId(page: Page, name: string): Promise<string> {
  const { items } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string; name: string }[] };
  return items.find((exercise) => exercise.name === name)!.id;
}

async function createTemplate(page: Page, names: string[] = [BENCH, CROSS], name = "Push"): Promise<Template> {
  const exerciseIds = [];
  for (const exercise of names) exerciseIds.push(await exerciseId(page, exercise));
  const response = await page.request.post("/api/v1/workout-templates", { headers: headers(), data: { name, exerciseIds } });
  expect(response.status()).toBe(201);
  return response.json();
}

async function readTemplate(page: Page, id: string): Promise<Template> {
  return (await page.request.get(`/api/v1/workout-templates/${id}`)).json();
}

const namesOf = async (page: Page, id: string) => (await readTemplate(page, id)).exercises.map((exercise) => exercise.name);

/** Opens the template and waits for the exercise catalog the picker reads (read with the screen, so it works offline). */
async function openTemplate(page: Page, id: string) {
  const catalog = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/exercises" && response.ok());
  await page.goto(`/workouts/templates/${id}`);
  await catalog;
}

const items = (page: Page) => page.getByRole("list", { name: "テンプレートの種目" }).getByRole("listitem");
const exercisesRegion = (page: Page) => page.getByRole("region", { name: "種目", exact: true });

async function pick(page: Page, scope: Page | Locator, name: string) {
  await scope.getByRole("button", { name: "種目を追加" }).click();
  const picker = page.getByRole("dialog", { name: "テンプレートに種目を追加" });
  await picker.getByLabel("種目を検索", { exact: true }).fill(name);
  await picker.getByRole("button", { name, exact: true }).click();
  await expect(picker).toBeHidden();
}

test.describe("template list and creation", () => {
  test("is reached from Workouts, creates a template with exercises in the chosen order, then opens it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await page.getByRole("navigation", { name: "筋トレのメニュー" }).getByRole("link", { name: "テンプレート" }).click();
    await expect(page).toHaveURL(/\/workouts\/templates$/);
    await expect(page.getByRole("heading", { level: 1, name: "トレーニングテンプレート" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "メインナビゲーション" }).getByRole("link", { name: "筋トレ" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("テンプレートはまだありません")).toBeVisible();
    await page.getByRole("link", { name: "テンプレートを作成" }).first().click();
    await expect(page).toHaveURL(/\/workouts\/templates\/new$/);
    const form = page.getByRole("form", { name: "新しいテンプレート" });

    // Nothing entered: the error is under the name, which gets the focus; nothing is saved.
    await form.getByRole("button", { name: "作成する" }).click();
    await expect(form.getByText("名称を入力してください。")).toBeVisible();
    await expect(form.getByLabel("名称", { exact: true })).toBeFocused();

    await form.getByLabel("名称", { exact: true }).fill("Push");
    await form.getByLabel("メモ(任意)").fill("胸の日");
    await pick(page, form, BENCH);
    await pick(page, form, CROSS);
    // An exercise already in the list is not offered again.
    await form.getByRole("button", { name: "種目を追加" }).click();
    const picker = page.getByRole("dialog", { name: "テンプレートに種目を追加" });
    await picker.getByLabel("種目を検索", { exact: true }).fill(BENCH);
    await expect(picker.getByRole("button", { name: BENCH, exact: true })).toHaveCount(0);
    await picker.getByRole("button", { name: "閉じる" }).click();
    await expect(picker).toBeHidden();

    await pick(page, form, DUMBBELL);
    await form.getByRole("button", { name: `「${CROSS}」を上へ` }).click();
    await expect(items(page).first()).toContainText(CROSS);
    // ↓ and Remove in the form change only the draft: the order sent is the one on screen.
    await form.getByRole("button", { name: `「${CROSS}」を下へ` }).click();
    await form.getByRole("button", { name: `「${CROSS}」を下へ` }).click();
    await expect(items(page)).toHaveText([new RegExp(BENCH), new RegExp(DUMBBELL), new RegExp(CROSS)]);
    await form.getByRole("button", { name: `「${DUMBBELL}」をテンプレートから外す` }).click();
    await form.getByRole("button", { name: `「${CROSS}」を上へ` }).click();
    await expect(items(page)).toHaveText([new RegExp(CROSS), new RegExp(BENCH)]);
    expect((await (await page.request.get("/api/v1/workout-templates")).json()).items).toEqual([]);
    await form.getByRole("button", { name: "作成する" }).click();

    await expect(page).toHaveURL(/\/workouts\/templates\/[0-9a-f-]{36}$/);
    await expect(page.getByText("「Push」を作成しました")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Push" })).toBeVisible();
    const id = page.url().split("/").pop()!;
    const saved = await readTemplate(page, id);
    expect(saved).toMatchObject({ name: "Push", note: "胸の日", version: 1 });
    expect(saved.exercises.map((exercise) => exercise.name)).toEqual([CROSS, BENCH]);

    await page.getByRole("link", { name: "トレーニングテンプレートへ戻る" }).click();
    const row = page.getByRole("list", { name: "テンプレート一覧" }).getByRole("listitem").filter({ hasText: "Push" });
    await expect(row).toContainText("2 種目");
    await expect(row).toContainText(`${CROSS} · ${BENCH}`);
  });

  test("shows loading, then unavailable with a retry that loads the list", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    await createTemplate(page);
    let fail = true;
    await page.route("**/api/v1/workout-templates", (route) => (fail ? route.fulfill({ status: 503, body: "{}" }) : route.continue()));
    await page.goto("/workouts/templates");
    await expect(page.getByText("通信できなかったため、内容を表示できませんでした。")).toBeVisible();
    fail = false;
    await page.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByRole("list", { name: "テンプレート一覧" })).toContainText("Push");
  });
});

test.describe("template detail", () => {
  test("shows unavailable with a retry when the template cannot be read, and the retry opens it", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    let fail = true;
    await page.route(`**/api/v1/workout-templates/${template.id}`, (route) => (fail ? route.fulfill({ status: 503, body: "{}" }) : route.continue()));
    await page.goto(`/workouts/templates/${template.id}`);
    await expect(page.getByText("通信できなかったため、内容を表示できませんでした。")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "テンプレートの詳細" })).toBeVisible();
    fail = false;
    await page.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Push" })).toBeVisible();
    await expect(items(page)).toHaveCount(2);
  });

  test("name and note save as typed; adding, removing and moving an exercise each save the list", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);

    await page.getByLabel("名称", { exact: true }).fill("Push A");
    await page.getByLabel("メモ(任意)").fill("胸と肩");
    await expect.poll(async () => (await readTemplate(page, template.id)).note).toBe("胸と肩");
    expect((await readTemplate(page, template.id)).name).toBe("Push A");
    await expect(page.getByRole("heading", { level: 1, name: "Push A" })).toBeVisible();

    await pick(page, exercisesRegion(page), DUMBBELL);
    await expect.poll(() => namesOf(page, template.id)).toEqual([BENCH, CROSS, DUMBBELL]);
    await page.getByRole("button", { name: `「${DUMBBELL}」を上へ` }).click();
    await expect.poll(() => namesOf(page, template.id)).toEqual([BENCH, DUMBBELL, CROSS]);
    await page.getByRole("button", { name: `「${BENCH}」をテンプレートから外す` }).click();
    await expect.poll(() => namesOf(page, template.id)).toEqual([DUMBBELL, CROSS]);
    await expect(exercisesRegion(page).getByRole("status").first()).toContainText("保存しました");

    // Emptying the name is refused next to it and not sent.
    await page.getByLabel("名称", { exact: true }).fill(" ");
    await page.getByLabel("名称", { exact: true }).blur();
    await expect(page.getByText("名称を入力してください。")).toBeVisible();
    expect((await readTemplate(page, template.id)).name).toBe("Push A");

    // A reload shows what the server holds.
    await page.reload();
    await expect(items(page).first()).toContainText(DUMBBELL);
    await expect(page.getByLabel("名称", { exact: true })).toHaveValue("Push A");
  });

  test("offline: an add and then a move are both saved in order after reconnecting", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);

    await context.setOffline(true);
    await pick(page, exercisesRegion(page), DUMBBELL);
    await expect(items(page)).toHaveCount(3);
    await expect(exercisesRegion(page).getByRole("status").first()).toHaveAttribute("data-state", "networkError");
    // The move is built on the list that already holds the unsent exercise.
    await page.getByRole("button", { name: `「${DUMBBELL}」を上へ` }).click();
    await expect(items(page).nth(1)).toContainText(DUMBBELL);

    await context.setOffline(false);
    await expect.poll(() => namesOf(page, template.id)).toEqual([BENCH, DUMBBELL, CROSS]);
    await expect(exercisesRegion(page).getByRole("status").first()).toContainText("保存しました");
    expect((await readTemplate(page, template.id)).version).toBe(3);
    await expect(page.getByText("ほかの操作で更新")).toHaveCount(0);
  });

  test("offline: the name, the note and the exercises edited in a row are all saved after reconnecting, without conflicting with each other", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);

    await context.setOffline(true);
    await page.getByLabel("名称", { exact: true }).fill("Push B");
    await page.getByLabel("名称", { exact: true }).blur();
    await page.getByLabel("メモ(任意)").fill("軽め");
    await page.getByLabel("メモ(任意)").blur();
    await page.getByRole("button", { name: `「${CROSS}」を上へ` }).click();
    await page.getByRole("button", { name: `「${BENCH}」をテンプレートから外す` }).click();
    await expect(page.getByRole("region", { name: "名称とメモ" }).getByRole("status").first()).toHaveAttribute("data-state", "networkError");

    await context.setOffline(false);
    await expect.poll(async () => (await readTemplate(page, template.id)).exercises.map((exercise) => exercise.name)).toEqual([CROSS]);
    const saved = await readTemplate(page, template.id);
    expect(saved).toMatchObject({ name: "Push B", note: "軽め" });
    await expect(page.getByRole("button", { name: /自分の入力で上書き/ })).toHaveCount(0);
    await expect(page.getByText("保存できませんでした")).toHaveCount(0);
  });

  test("a move over a list changed elsewhere is a conflict: keeping mine saves my order, using the latest shows theirs", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page, [BENCH, CROSS, DUMBBELL]);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(3);
    // Another tab drops the dumbbell press.
    const ids = template.exercises.map((exercise) => exercise.exerciseId);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: 1, exerciseIds: ids.slice(0, 2) } })).status()).toBe(200);

    await page.getByRole("button", { name: `「${DUMBBELL}」を上へ` }).click();
    const region = exercisesRegion(page);
    await expect(region).toContainText(`${BENCH} · ${CROSS}`);
    await expect(region).toContainText(`${BENCH} · ${DUMBBELL} · ${CROSS}`);
    await region.getByRole("button", { name: /自分の入力で上書き/ }).click();
    await expect.poll(() => namesOf(page, template.id)).toEqual([BENCH, DUMBBELL, CROSS]);

    // Again from another tab, then the latest is taken.
    const latest = await readTemplate(page, template.id);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: latest.version, exerciseIds: [ids[1]] } })).status()).toBe(200);
    await page.getByRole("button", { name: `「${CROSS}」を上へ` }).click();
    await region.getByRole("button", { name: /最新の値を使う/ }).click();
    await expect(items(page)).toHaveCount(1);
    await expect(items(page).first()).toContainText(CROSS);
    expect(await namesOf(page, template.id)).toEqual([CROSS]);
  });

  test("archives after confirming (leaving the list) and restores", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await page.getByRole("button", { name: "アーカイブ", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "「Push」をアーカイブしますか" });
    await confirm.getByRole("button", { name: "アーカイブする" }).click();
    await expect(page.getByText("「Push」をアーカイブしました")).toBeVisible();
    await expect(page.getByText("一覧と「テンプレートから開始」には出ません")).toBeVisible();
    expect((await readTemplate(page, template.id)).archived).toBe(true);

    await page.goto("/workouts/templates");
    await expect(page.getByText("テンプレートはまだありません")).toBeVisible();
    await page.getByLabel("アーカイブ済みも表示").check();
    const row = page.getByRole("list", { name: "テンプレート一覧" }).getByRole("listitem").filter({ hasText: "Push" });
    await expect(row).toContainText("アーカイブ済み");
    await row.getByRole("link").click();
    await page.getByRole("button", { name: "アーカイブを解除" }).click();
    await expect(page.getByText("「Push」のアーカイブを解除しました")).toBeVisible();
    expect((await readTemplate(page, template.id)).archived).toBe(false);
  });

  test("an archive over a change elsewhere is a conflict; using the latest leaves nothing unsent and archiving again works", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: 1, name: "Push X" } })).status()).toBe(200);
    await page.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    const region = page.getByRole("region", { name: "アーカイブ" });
    await region.getByRole("button", { name: /最新の値を使う/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Push X" })).toBeVisible();
    await page.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    await expect(page.getByText("「Push X」をアーカイブしました")).toBeVisible();
    expect((await readTemplate(page, template.id)).archived).toBe(true);
  });

  test("a refused archive is reported once at the top and the template is re-read", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    const unknown = await page.request.get(`/api/v1/workout-templates/${randomUUID()}`);
    const notFound = { status: unknown.status(), body: await unknown.text(), contentType: "application/json" };
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);
    let reads = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === `/api/v1/workout-templates/${template.id}`) reads += 1;
    });
    await page.route(`**/api/v1/workout-templates/${template.id}`, (route) => (route.request().method() === "PATCH" ? route.fulfill(notFound) : route.continue()));
    await page.getByRole("button", { name: "アーカイブ", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "アーカイブする" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "対象の記録が見つかりません" });
    await expect(alert).toHaveCount(1);
    await expect.poll(() => reads).toBeGreaterThan(0);
    await alert.getByRole("button", { name: "破棄" }).click();
    await expect(alert).toHaveCount(0);
    expect((await readTemplate(page, template.id)).archived).toBe(false);
  });

  test("an archived exercise in the template is marked, and the template still saves", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const own = await page.request.post("/api/v1/exercises", { headers: headers(), data: { name: "自作ロウ", category: "back", equipment: "cable", recordMode: "weighted", sideMultiplier: 1, muscleTags: [] } });
    expect(own.status()).toBe(201);
    const ownExercise = (await own.json()) as { id: string; version: number };
    const template = await createTemplate(page, [BENCH]);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: 1, exerciseIds: [template.exercises[0]!.exerciseId, ownExercise.id] } })).status()).toBe(200);
    expect((await page.request.patch(`/api/v1/exercises/${ownExercise.id}`, { headers: headers(), data: { version: ownExercise.version, archived: true } })).status()).toBe(200);

    await openTemplate(page, template.id);
    const archivedRow = items(page).filter({ hasText: "自作ロウ" });
    await expect(archivedRow).toContainText("アーカイブ済み");
    await page.getByRole("button", { name: "「自作ロウ」を上へ" }).click();
    await expect.poll(() => namesOf(page, template.id)).toEqual(["自作ロウ", BENCH]);
  });

  test("a refused list is reported once at the top and the template is re-read; discarding it shows the list the server holds", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    const unknown = await page.request.get(`/api/v1/workout-templates/${randomUUID()}`);
    const notFound = { status: unknown.status(), body: await unknown.text(), contentType: "application/json" };
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);
    let reads = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === `/api/v1/workout-templates/${template.id}`) reads += 1;
    });
    await page.route(`**/api/v1/workout-templates/${template.id}`, (route) => (route.request().method() === "PATCH" ? route.fulfill(notFound) : route.continue()));

    await page.getByRole("button", { name: `「${CROSS}」を上へ` }).click();
    const alert = page.getByRole("alert").filter({ hasText: "対象の記録が見つかりません" });
    await expect(alert).toHaveCount(1);
    await expect.poll(() => reads).toBeGreaterThan(0);
    await alert.getByRole("button", { name: "破棄" }).click();
    await expect(alert).toHaveCount(0);
    await expect(items(page).first()).toContainText(BENCH);
    expect(await namesOf(page, template.id)).toEqual([BENCH, CROSS]);
  });

  test("at the limit of 50 exercises, adding is disabled with the reason", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const { items: catalog } = (await (await page.request.get("/api/v1/exercises")).json()) as { items: { id: string }[] };
    expect(catalog.length).toBeGreaterThan(50);
    const response = await page.request.post("/api/v1/workout-templates", { headers: headers(), data: { name: "Full", exerciseIds: catalog.slice(0, 50).map((e) => e.id) } });
    const full = (await response.json()) as Template;
    await openTemplate(page, full.id);
    await expect(items(page)).toHaveCount(50);
    await expect(exercisesRegion(page).getByRole("button", { name: "種目を追加" })).toBeDisabled();
    await expect(page.getByText("種目は 50 個まで")).toBeVisible();
  });

  test("another user's template is the same not found as an unknown one", async ({ page, context, browser }) => {
    const otherContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL });
    await signIn(otherContext);
    const otherPage = await otherContext.newPage();
    await otherPage.goto("/workouts");
    const theirs = await createTemplate(otherPage);
    await otherContext.close();

    await signIn(context);
    await page.goto(`/workouts/templates/${theirs.id}`);
    await expect(page.getByText("テンプレートが見つかりません")).toBeVisible();
    await page.goto(`/workouts/templates/${randomUUID()}`);
    await expect(page.getByText("テンプレートが見つかりません")).toBeVisible();
  });
});

test.describe("mobile (390px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("create floats above the bottom navigation; the create button and 「種目を追加」 stick at the bottom; nothing scrolls sideways", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page, [BENCH, CROSS, DUMBBELL]);
    await page.goto("/workouts/templates");
    const create = page.getByRole("link", { name: "テンプレートを作成" }).first();
    const box = (await create.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(844 - 160);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.goto("/workouts/templates/new");
    const submit = page.getByRole("button", { name: "作成する" });
    const bar = (await submit.boundingBox())!;
    expect(bar.y + bar.height).toBeLessThanOrEqual(844);
    expect(bar.y).toBeGreaterThan(844 - 220);

    await openTemplate(page, template.id);
    await items(page).first().scrollIntoViewIfNeeded();
    const add = exercisesRegion(page).getByRole("button", { name: "種目を追加" });
    const addBox = (await add.boundingBox())!;
    expect(addBox.y + addBox.height).toBeLessThanOrEqual(844);
    expect(addBox.y).toBeGreaterThan(844 - 220);
    expect(addBox.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test.describe("English", () => {
  test("shows the template screens in English", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    expect((await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } })).status()).toBe(200);
    const template = await createTemplate(page);
    await page.goto("/workouts/templates");
    await expect(page.getByRole("heading", { level: 1, name: "Workout templates" })).toBeVisible();
    await expect(page.getByText("2 exercises")).toBeVisible();
    await openTemplate(page, template.id);
    await expect(page.getByRole("button", { name: "Move “Cable Crossover” up" })).toBeVisible();
  });
});
