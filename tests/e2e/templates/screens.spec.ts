import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { settledBox, waitForLayoutSettled } from "../support/layout";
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
/** The detail's edit form, named by the template's saved name. */
const form = (page: Page, name: string) => page.getByRole("form", { name: `テンプレート「${name}」` });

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
    await page.getByRole("navigation", { name: "ワークアウトのメニュー" }).getByRole("link", { name: "テンプレート" }).click();
    await expect(page).toHaveURL(/\/workouts\/templates$/);
    await expect(page.getByRole("heading", { level: 1, name: "ワークアウトテンプレート" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "メインナビゲーション" }).getByRole("link", { name: "ワークアウト" })).toHaveAttribute("aria-current", "page");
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

    await page.getByRole("link", { name: "ワークアウトテンプレートへ戻る" }).click();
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

  test("name, note and exercises are edited on the page and sent together by 「変更を保存」 in the bar; nothing autosaves", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);
    const patches: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "PATCH" && new URL(request.url()).pathname === `/api/v1/workout-templates/${template.id}`) patches.push(request.postData() ?? "");
    });
    // No autosave hint anywhere on the screen.
    await expect(page.locator("#main")).not.toContainText("自動");

    const f = form(page, "Push");
    await f.getByLabel("名称", { exact: true }).fill("Push A");
    await f.getByLabel("名称", { exact: true }).blur();
    await f.getByLabel("メモ(任意)").fill("胸と肩");
    await f.getByLabel("メモ(任意)").blur();
    await pick(page, f, DUMBBELL);
    await f.getByRole("button", { name: `「${DUMBBELL}」を上へ` }).click();
    await f.getByRole("button", { name: `「${BENCH}」をテンプレートから外す` }).click();
    await expect(items(page)).toHaveText([new RegExp(DUMBBELL), new RegExp(CROSS)]);
    // Longer than the old typing pause (800ms): still nothing sent, the bar says it is not saved yet.
    await page.waitForTimeout(1_500);
    expect(patches).toEqual([]);
    expect(await readTemplate(page, template.id)).toMatchObject({ name: "Push", note: "", version: 1 });
    await expect(page.locator(".ui-submit-bar__state")).toHaveAttribute("data-state", "editing");

    await f.getByRole("button", { name: "変更を保存", exact: true }).click();
    // Saved: the title and the form take the new name.
    await expect(page.getByRole("heading", { level: 1, name: "Push A" })).toBeVisible();
    await expect(form(page, "Push A").getByRole("status").first()).toContainText("保存しました");
    const saved = await readTemplate(page, template.id);
    expect(saved).toMatchObject({ name: "Push A", note: "胸と肩", version: 2 });
    expect(saved.exercises.map((exercise) => exercise.name)).toEqual([DUMBBELL, CROSS]);
    expect(patches).toHaveLength(1);
    await expect(page.getByRole("heading", { level: 1, name: "Push A" })).toBeVisible();

    // Emptying the name is refused next to it, focused, and not sent.
    const g = form(page, "Push A");
    await g.getByLabel("名称", { exact: true }).fill(" ");
    await g.getByRole("button", { name: "変更を保存", exact: true }).click();
    await expect(g.getByText("名称を入力してください。")).toBeVisible();
    await expect(g.getByLabel("名称", { exact: true })).toBeFocused();
    expect(patches).toHaveLength(1);
    expect((await readTemplate(page, template.id)).name).toBe("Push A");

    // A reload shows what the server holds.
    await page.reload();
    await expect(items(page).first()).toContainText(DUMBBELL);
    await expect(page.getByLabel("名称", { exact: true })).toHaveValue("Push A");
    await expect(page.getByLabel("メモ(任意)")).toHaveValue("胸と肩");
  });

  test("offline: the save keeps the input with its state, and is sent once after reconnecting", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);

    await context.setOffline(true);
    const f = form(page, "Push");
    await f.getByLabel("名称", { exact: true }).fill("Push B");
    await pick(page, f, DUMBBELL);
    await f.getByRole("button", { name: `「${DUMBBELL}」を上へ` }).click();
    await f.getByRole("button", { name: "変更を保存", exact: true }).click();
    await expect(f.getByRole("status").first()).toHaveAttribute("data-state", "networkError");
    await expect(f.getByLabel("名称", { exact: true })).toHaveValue("Push B");
    await expect(items(page)).toHaveText([new RegExp(BENCH), new RegExp(DUMBBELL), new RegExp(CROSS)]);

    await context.setOffline(false);
    await expect.poll(async () => (await readTemplate(page, template.id)).version).toBe(2);
    const saved = await readTemplate(page, template.id);
    expect(saved.name).toBe("Push B");
    expect(saved.exercises.map((exercise) => exercise.name)).toEqual([BENCH, DUMBBELL, CROSS]);
    await expect(page.getByRole("button", { name: /自分の入力で上書き/ })).toHaveCount(0);
  });

  test("a save over a change made elsewhere is a conflict: keeping mine saves my input, using the latest shows theirs", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page, [BENCH, CROSS, DUMBBELL]);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(3);
    // Another tab drops the dumbbell press.
    const ids = template.exercises.map((exercise) => exercise.exerciseId);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: 1, exerciseIds: ids.slice(0, 2) } })).status()).toBe(200);

    const f = form(page, "Push");
    await f.getByRole("button", { name: `「${DUMBBELL}」を上へ` }).click();
    await f.getByRole("button", { name: "変更を保存", exact: true }).click();
    const conflict = page.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText(`Push / ${BENCH} · ${CROSS}`);
    await expect(conflict).toContainText(`Push / ${BENCH} · ${DUMBBELL} · ${CROSS}`);
    expect(await namesOf(page, template.id)).toEqual([BENCH, CROSS]);
    await conflict.getByRole("button", { name: /自分の入力で上書き/ }).click();
    await expect.poll(() => namesOf(page, template.id)).toEqual([BENCH, DUMBBELL, CROSS]);
    await expect(conflict).toHaveCount(0);

    // Again from another tab, then the latest is taken.
    const latest = await readTemplate(page, template.id);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: latest.version, exerciseIds: [ids[1]] } })).status()).toBe(200);
    await f.getByRole("button", { name: `「${CROSS}」を上へ` }).click();
    await f.getByRole("button", { name: "変更を保存", exact: true }).click();
    await conflict.getByRole("button", { name: /最新の値を使う/ }).click();
    await expect(items(page)).toHaveCount(1);
    await expect(items(page).first()).toContainText(CROSS);
    expect(await namesOf(page, template.id)).toEqual([CROSS]);
  });

  test("a template changed elsewhere and read again while editing is a conflict on save, never an overwrite of their change", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);
    await form(page, "Push").getByLabel("名称", { exact: true }).fill("Mine");

    // Another device renames the template and drops the bench press; this screen then reads it again (reconnect).
    const ids = template.exercises.map((exercise) => exercise.exerciseId);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: 1, name: "Theirs", exerciseIds: [ids[1]] } })).status()).toBe(200);
    const reread = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/workout-templates/${template.id}` && response.request().method() === "GET" && response.ok());
    await context.setOffline(true);
    await context.setOffline(false);
    await reread;
    await expect(page.getByRole("heading", { level: 1, name: "Theirs" })).toBeVisible();
    const f = form(page, "Theirs");
    // The input typed before the re-read stays.
    await expect(f.getByLabel("名称", { exact: true })).toHaveValue("Mine");

    await f.getByRole("button", { name: "変更を保存", exact: true }).click();
    const conflict = page.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toBeVisible();
    await expect(conflict).toContainText(`Theirs / ${CROSS}`);
    await expect(conflict).toContainText("名称・メモだけを上書き(Mine / メモ: —)、種目は最新のまま");
    const saved = await readTemplate(page, template.id);
    expect(saved).toMatchObject({ name: "Theirs", version: 2 });
    expect(saved.exercises.map((exercise) => exercise.name)).toEqual([CROSS]);
  });

  test("a name saved over another tab's change of the exercises says it overwrites the name and note only, and keeps their exercises", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);
    const ids = template.exercises.map((exercise) => exercise.exerciseId);
    expect((await page.request.patch(`/api/v1/workout-templates/${template.id}`, { headers: headers(), data: { version: 1, exerciseIds: [ids[1]] } })).status()).toBe(200);

    const f = form(page, "Push");
    await f.getByLabel("名称", { exact: true }).fill("Push C");
    await f.getByRole("button", { name: "変更を保存", exact: true }).click();
    const conflict = page.getByRole("group", { name: /ほかの操作で更新されました/ });
    await expect(conflict).toContainText("名称・メモだけを上書き(Push C / メモ: —)、種目は最新のまま");
    await expect(conflict).toContainText(`Push / ${CROSS}`);
    await conflict.getByRole("button", { name: /自分の入力で上書き/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Push C" })).toBeVisible();
    const saved = await readTemplate(page, template.id);
    expect(saved.name).toBe("Push C");
    expect(saved.exercises.map((exercise) => exercise.name)).toEqual([CROSS]);
  });

  test("leaving with changes not saved asks nothing and sends nothing; a saved but unsent change stays, comes back with the screen, and asks before the tab is left", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/workouts");
    const template = await createTemplate(page);
    await openTemplate(page, template.id);
    await expect(items(page)).toHaveCount(2);
    const prompts: string[] = [];
    page.on("dialog", (dialog) => {
      prompts.push(dialog.type());
      void dialog.accept();
    });

    // (a) Typed, not saved: the back link leaves without a question, nothing is sent, and the screen shows the server's values again.
    const f = form(page, "Push");
    await f.getByLabel("名称", { exact: true }).fill("下書き");
    await f.getByRole("button", { name: `「${BENCH}」をテンプレートから外す` }).click();
    await page.getByRole("link", { name: "ワークアウトテンプレートへ戻る" }).click();
    await expect(page).toHaveURL(/\/workouts\/templates$/);
    await expect(page.getByRole("list", { name: "テンプレート一覧" })).toContainText("Push");
    expect(prompts).toEqual([]);
    expect(await readTemplate(page, template.id)).toMatchObject({ name: "Push", version: 1 });
    await page.getByRole("list", { name: "テンプレート一覧" }).getByRole("link", { name: /Push/ }).click();
    await expect(form(page, "Push").getByLabel("名称", { exact: true })).toHaveValue("Push");
    await expect(items(page)).toHaveCount(2);
    await page.reload();
    expect(prompts).toEqual([]);

    // (b) Saved but not sent (the network fails): the change is kept when leaving and shown again on return; leaving the tab asks first.
    await expect(items(page)).toHaveCount(2);
    const api = `**/api/v1/workout-templates/${template.id}`;
    await page.route(api, (route) => (route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue()));
    await form(page, "Push").getByLabel("名称", { exact: true }).fill("Push D");
    await form(page, "Push").getByRole("button", { name: "変更を保存", exact: true }).click();
    await expect(form(page, "Push").getByRole("status").first()).toHaveAttribute("data-state", "networkError");
    await page.getByRole("link", { name: "ワークアウトテンプレートへ戻る" }).click();
    await expect(page).toHaveURL(/\/workouts\/templates$/);
    expect(prompts).toEqual([]);
    await expect(page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ })).toContainText("テンプレート「Push」");
    await page.goBack();
    await expect(form(page, "Push").getByLabel("名称", { exact: true })).toHaveValue("Push D");
    await expect(form(page, "Push").getByRole("status").first()).toHaveAttribute("data-state", "networkError");
    expect((await readTemplate(page, template.id)).name).toBe("Push");
    await page.unroute(api);
    // Reloading asks first; the kept change is sent again after the reload.
    await page.reload();
    expect(prompts).toEqual(["beforeunload"]);
    await expect.poll(async () => (await readTemplate(page, template.id)).name).toBe("Push D");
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
    await page.getByRole("button", { name: "変更を保存", exact: true }).click();
    await expect.poll(() => namesOf(page, template.id)).toEqual(["自作ロウ", BENCH]);
  });

  test("a refused save is reported once at the top and the template is re-read; discarding it shows what the server holds", async ({ page, context }) => {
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

    await form(page, "Push").getByRole("button", { name: `「${CROSS}」を上へ` }).click();
    await form(page, "Push").getByRole("button", { name: "変更を保存", exact: true }).click();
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
    await expect(form(page, "Full").getByRole("button", { name: "種目を追加" })).toBeDisabled();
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

  test("create floats above the bottom navigation; the create and save buttons stick at the bottom; nothing scrolls sideways", async ({ page, context }) => {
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
    await waitForLayoutSettled(page);
    // Once the edit form is reached, its save button sticks at the bottom of the screen; 「種目を追加」 is an outlined button in the form.
    await form(page, "Push").getByLabel("名称", { exact: true }).scrollIntoViewIfNeeded();
    const save = page.getByRole("button", { name: "変更を保存", exact: true });
    const saveBox = await settledBox(save);
    expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(844);
    expect(saveBox.y).toBeGreaterThan(844 - 220);
    expect(saveBox.height).toBeGreaterThanOrEqual(44);
    await expect(form(page, "Push").getByRole("button", { name: "種目を追加" })).toHaveClass(/ui-button--secondary/);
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
    const f = page.getByRole("form", { name: "Template “Push”" });
    await expect(f.getByRole("button", { name: "Move “Cable Crossover” up" })).toBeVisible();
    await expect(page.locator("#main")).not.toContainText("automatically");
    await f.getByLabel("Name", { exact: true }).fill("Push E");
    await f.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Push E" })).toBeVisible();
    await expect(page.getByRole("form", { name: "Template “Push E”" }).getByRole("status").first()).toContainText("Saved");
  });
});
