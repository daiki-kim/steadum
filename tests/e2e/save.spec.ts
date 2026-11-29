import { randomUUID } from "node:crypto";

import type { Dialog, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../support/test-database";
import { expect, test } from "./fixtures";
import { sessionCookieFor, signIn as signInAs } from "./support/login";

/**
 * The save-state machinery (src/client, src/ui/save) end to end: the
 * `/save-fixture` screen inside the app shell saves real `custom_menus` rows
 * through the HTTP layer (real session auth, B-004) into this run's database.
 * Each test signs in as its own user, so row counts are scoped to the test.
 */

const API_GLOB = "**/ui-fixtures/api/**";

let sql: postgres.Sql;

test.beforeAll(() => {
  const url = new URL(adminUrl());
  url.pathname = `/${process.env.E2E_DATABASE_NAME}`;
  sql = postgres(url.toString(), { max: 2, onnotice: () => {} });
});

test.afterAll(async () => {
  await sql.end();
});

async function signIn(context: Parameters<typeof signInAs>[0]): Promise<string> {
  return (await signInAs(context)).userId;
}

/** State-changing API calls must carry the app's Origin (CSRF check, B-004), as the browser's do. */
const origin = () => ({ Origin: process.env.E2E_BASE_URL! });

async function menusOf(owner: string): Promise<Array<{ name: string; version: number }>> {
  return sql<Array<{ name: string; version: number }>>`SELECT name, version FROM custom_menus WHERE owner_id = ${owner} ORDER BY created_at, id`;
}

async function notesOf(owner: string): Promise<Array<{ name: string; note: string; version: number }>> {
  return sql<Array<{ name: string; note: string; version: number }>>`SELECT name, note, version FROM custom_menus WHERE owner_id = ${owner} ORDER BY created_at, id`;
}

/** Creates a menu through the API (shares the page's cookie). */
async function createMenu(page: Page, name: string): Promise<{ id: string; name: string; version: number }> {
  const res = await page.request.post("/ui-fixtures/api/menus", { data: { name }, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
  expect(res.status()).toBe(201);
  return res.json();
}

const createForm = (page: Page) => page.getByTestId("create-menu");
const createStatus = (page: Page) => createForm(page).getByRole("status");
const unsent = (page: Page) => page.getByRole("region", { name: /未送信の変更が \d+ 件あります/ });
// Filtered by its heading: Next.js's route announcer is also role=alert.
const pageErrors = (page: Page) => page.getByRole("alert").filter({ has: page.getByRole("heading", { name: "保存できませんでした" }) });
const mainNav = (page: Page) => page.getByRole("navigation", { name: "メインナビゲーション" });

test("fixture screen and API are not served without UI_FIXTURES", async ({ playwright }) => {
  const ctx = await playwright.request.newContext({ baseURL: process.env.E2E_DB_DOWN_BASE_URL });
  try {
    // Signed out, the app layout sends the fixture screen to /login like any other screen
    // (with a session it would be the 404 of src/app/(app)/save-fixture/page.tsx, unit-tested).
    const screen = await ctx.get("/save-fixture", { maxRedirects: 0 });
    expect(screen.status()).toBe(307);
    expect(screen.headers()["location"]).toMatch(/\/login$/);
    const api = await ctx.get("/ui-fixtures/api/menus");
    expect(api.status()).toBe(404);
    expect(await api.json()).toEqual({ error: { code: "not_found", message: "Resource not found." } });
  } finally {
    await ctx.dispose();
  }
});

test("input made offline survives moving to another screen and back, and the retry saves it exactly once", async ({ page, context }) => {
  const owner = await signIn(context);
  await page.goto("/save-fixture");
  await expect(page.getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();
  await expect(unsent(page)).toHaveCount(0);

  await context.setOffline(true);
  await createForm(page).getByLabel("新しいメニュー名").fill("朝食セット");
  await createForm(page).getByRole("button", { name: "追加" }).click();

  await expect(createStatus(page)).toHaveAttribute("data-state", "networkError");
  await expect(createStatus(page)).toContainText("通信できず保存できませんでした(入力は保持しています)");
  await expect(unsent(page)).toContainText("新しいメニュー");
  await expect(unsent(page)).toHaveAccessibleName("未送信の変更が 1 件あります");

  // Moving to another screen needs the server to render it (dynamic routes), so
  // from here the API stays cut at the request level while pages can load.
  // Coming back online fires the queue's automatic resend, which must fail too.
  await page.route(API_GLOB, (route) => route.abort("internetdisconnected"));
  const autoRetry = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/ui-fixtures/api/menus"));
  await context.setOffline(false);
  await autoRetry;
  await expect(createStatus(page)).toHaveAttribute("data-state", "networkError");

  // Another screen: the notice is part of the shell.
  await mainNav(page).getByRole("link", { name: "今日" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "今日" })).toBeVisible();
  await expect(unsent(page)).toContainText("新しいメニュー");

  // And back.
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "保存状態フィクスチャ" })).toBeVisible();
  await expect(createForm(page).getByLabel("新しいメニュー名")).toHaveValue("朝食セット");
  await expect(createStatus(page)).toHaveAttribute("data-state", "networkError");
  await expect(unsent(page)).toBeVisible();
  expect(await menusOf(owner)).toEqual([]);

  // The API is reachable again: retrying saves it, once.
  await page.unrouteAll();
  await unsent(page).getByRole("button", { name: "すべて再試行" }).click();
  await expect(createStatus(page)).toHaveAttribute("data-state", "saved");
  await expect(createStatus(page)).toContainText("保存しました");
  await expect(unsent(page)).toHaveCount(0);
  await expect(page.getByRole("listitem").getByLabel("メニュー名")).toHaveValue("朝食セット");
  await expect(createForm(page).getByLabel("新しいメニュー名")).toHaveValue("");
  expect(await menusOf(owner)).toEqual([{ name: "朝食セット", version: 1 }]);
});

test("unsent input survives a reload and is resent with the same Idempotency-Key", async ({ page, context }) => {
  const owner = await signIn(context);
  await page.goto("/save-fixture");
  await expect(page.getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();

  const keys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/ui-fixtures/api/menus")) keys.push(request.headers()["idempotency-key"] ?? "");
  });
  // The API is unreachable; pages still load.
  await page.route(API_GLOB, (route) => route.abort("internetdisconnected"));
  await createForm(page).getByLabel("新しいメニュー名").fill("夕食セット");
  await createForm(page).getByRole("button", { name: "追加" }).click();
  await expect(createStatus(page)).toHaveAttribute("data-state", "networkError");

  // Leaving with an unsent change asks first (spec 2.2); accepting keeps the queue in sessionStorage.
  const prompts: string[] = [];
  page.on("dialog", (dialog: Dialog) => {
    prompts.push(dialog.type());
    void dialog.accept();
  });
  await page.reload();
  expect(prompts).toEqual(["beforeunload"]);
  await expect(createForm(page).getByLabel("新しいメニュー名")).toHaveValue("夕食セット");
  await expect(unsent(page)).toContainText("新しいメニュー");
  await expect(createStatus(page)).toHaveAttribute("data-state", "networkError");

  await page.goto("/settings");
  expect(prompts).toEqual(["beforeunload", "beforeunload"]);
  await expect(unsent(page)).toContainText("新しいメニュー");
  await page.goto("/save-fixture");
  await expect(createForm(page).getByLabel("新しいメニュー名")).toHaveValue("夕食セット");

  await page.unrouteAll();
  await unsent(page).getByRole("button", { name: "すべて再試行" }).click();
  await expect(createStatus(page)).toHaveAttribute("data-state", "saved");
  expect(await menusOf(owner)).toEqual([{ name: "夕食セット", version: 1 }]);
  expect(keys.length).toBeGreaterThanOrEqual(2);
  expect(new Set(keys).size).toBe(1);
});

test("a retry after a lost response is replayed, not saved twice", async ({ page, context }) => {
  const owner = await signIn(context);
  await page.goto("/save-fixture");
  await expect(page.getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();

  let dropped = false;
  await page.route("**/ui-fixtures/api/menus", async (route) => {
    if (route.request().method() !== "POST" || dropped) return route.fallback();
    dropped = true;
    // The server commits the record, then the reply is lost on the way back.
    await route.fetch();
    await route.abort("connectionreset");
  });
  await createForm(page).getByLabel("新しいメニュー名").fill("昼食セット");
  await createForm(page).getByRole("button", { name: "追加" }).click();
  await expect(createStatus(page)).toHaveAttribute("data-state", "networkError");
  expect(await menusOf(owner)).toEqual([{ name: "昼食セット", version: 1 }]);

  const replay = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith("/ui-fixtures/api/menus"));
  await createStatus(page).getByRole("button", { name: "新しいメニューを再試行" }).click();
  expect((await replay).headers()["idempotent-replayed"]).toBe("true");
  await expect(createStatus(page)).toHaveAttribute("data-state", "saved");
  expect(await menusOf(owner)).toEqual([{ name: "昼食セット", version: 1 }]);
});

test("saving shows saving, then saved, as text", async ({ page, context }) => {
  await signIn(context);
  await page.goto("/save-fixture");
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/ui-fixtures/api/menus", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.fallback();
  });
  const input = createForm(page).getByLabel("新しいメニュー名");
  await input.fill("間食");
  await expect(createStatus(page)).toHaveAttribute("data-state", "editing");
  await expect(createStatus(page)).toContainText("未保存の変更があります");
  await createForm(page).getByRole("button", { name: "追加" }).click();
  await expect(createStatus(page)).toHaveAttribute("data-state", "saving");
  await expect(createStatus(page)).toContainText("保存中");
  release();
  await expect(createStatus(page)).toContainText("保存しました");
});

test("field errors sit next to their input; a refused change is a page error", async ({ page, context }) => {
  await signIn(context);
  const menu = await createMenu(page, "朝食");
  await page.goto("/save-fixture");
  const row = page.getByTestId(`menu-${menu.id}`);
  await expect(row.getByLabel("メニュー名")).toHaveValue("朝食");

  // Local check: nothing is sent.
  await createForm(page).getByRole("button", { name: "追加" }).click();
  await expect(createStatus(page)).toHaveAttribute("data-state", "validationError");
  await expect(createForm(page).getByLabel("新しいメニュー名")).toHaveAccessibleDescription("メニュー名を入力してください");

  // Server 422: shown under the input, not as a page error.
  await row.getByLabel("メニュー名").fill("x".repeat(81));
  await row.getByLabel("メニュー名").blur();
  await expect(row.getByRole("status").first()).toHaveAttribute("data-state", "validationError");
  await expect(row.getByLabel("メニュー名")).toHaveAccessibleDescription("この値は保存できませんでした(入力を見直してください)。");
  await expect(pageErrors(page)).toHaveCount(0);

  // The record is deleted elsewhere: the next save is refused with 404, a page error.
  const gone = await page.request.delete(`/ui-fixtures/api/menus/${menu.id}`, { headers: { "Idempotency-Key": randomUUID(), ...origin() } });
  expect(gone.status()).toBe(204);
  await row.getByLabel("メニュー名").fill("朝食2");
  await row.getByLabel("メニュー名").blur();
  const alert = pageErrors(page);
  await expect(alert).toContainText("対象の記録が見つかりません");
  await expect(alert.getByRole("heading", { name: "保存できませんでした" })).toBeVisible();
  // The page error is above the form, not inside the field.
  expect(await alert.evaluate((el, form) => !!(el.compareDocumentPosition(form!) & Node.DOCUMENT_POSITION_FOLLOWING), await createForm(page).elementHandle())).toBe(true);
  await alert.getByRole("button", { name: "破棄" }).click();
  await expect(pageErrors(page)).toHaveCount(0);
});

test("a stale version shows the latest value and lets the user keep theirs", async ({ page, context }) => {
  const owner = await signIn(context);
  const menu = await createMenu(page, "朝食");
  await page.goto("/save-fixture");
  const row = page.getByTestId(`menu-${menu.id}`);
  await expect(row.getByLabel("メニュー名")).toHaveValue("朝食");

  // Another device renames it (version 1 → 2) while this screen still holds version 1.
  const other = await page.request.patch(`/ui-fixtures/api/menus/${menu.id}`, { data: { name: "他端末の名前", version: 1 }, headers: { "Idempotency-Key": randomUUID(), ...origin() } });
  expect(other.status()).toBe(200);

  await row.getByLabel("メニュー名").fill("自分の名前");
  const status = row.getByRole("status").first();
  await expect(status).toHaveAttribute("data-state", "conflict");
  await expect(status).toContainText("ほかの操作で更新されています");
  const choice = row.getByRole("group", { name: "メニュー名はほかの操作で更新されました" });
  await expect(choice).toContainText("他端末の名前");
  await expect(choice).toContainText("自分の名前");
  await expect(unsent(page)).toContainText("メニュー名");

  await choice.getByRole("button", { name: "自分の入力で上書き" }).click();
  await expect(status).toHaveAttribute("data-state", "saved");
  expect(await menusOf(owner)).toEqual([{ name: "自分の名前", version: 3 }]);

  // Editing again right away builds on the version that save returned.
  await row.getByLabel("メニュー名").fill("自分の名前2");
  await expect(status).toHaveAttribute("data-state", "saved");
  await expect.poll(() => menusOf(owner)).toEqual([{ name: "自分の名前2", version: 4 }]);
});

test("a destructive action waits for confirmation", async ({ page, context }) => {
  const owner = await signIn(context);
  const menu = await createMenu(page, "削除候補");
  await page.goto("/save-fixture");
  const row = page.getByTestId(`menu-${menu.id}`);

  await row.getByRole("button", { name: "削除" }).click();
  const dialog = page.getByRole("dialog", { name: "メニューを削除しますか" });
  await expect(dialog).toBeVisible();
  await expect(row.getByRole("status").nth(2)).toHaveAttribute("data-state", "confirming");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByRole("button", { name: "削除" })).toBeFocused();
  expect(await menusOf(owner)).toHaveLength(1);

  await row.getByRole("button", { name: "削除" }).click();
  await dialog.getByRole("button", { name: "削除する" }).click();
  await expect(page.getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();
  expect(await menusOf(owner)).toEqual([]);
});

test("save controls are 44px tap targets and show a focus outline", async ({ page, context }) => {
  await signIn(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/save-fixture");
  await page.route(API_GLOB, (route) => route.abort("internetdisconnected"));
  await createForm(page).getByLabel("新しいメニュー名").fill("朝食セット");
  await createForm(page).getByRole("button", { name: "追加" }).click();
  const controls = [createStatus(page).getByRole("button", { name: "新しいメニューを再試行" }), unsent(page).getByRole("button", { name: "すべて再試行" })];
  for (const control of controls) {
    const box = await control.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    await control.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
    const outline = await control.evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`);
    expect(outline).not.toMatch(/^none|\b0px$/);
  }
});

test("another account signed in in the same tab never sees or resends the first one's unsent input", async ({ page, context }) => {
  const first = await signInAs(context);
  await page.goto("/save-fixture");
  await expect(page.getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();
  await page.route(API_GLOB, (route) => route.abort("internetdisconnected"));
  await createForm(page).getByLabel("新しいメニュー名").fill("Aさんのメニュー");
  await createForm(page).getByRole("button", { name: "追加" }).click();
  await expect(unsent(page)).toContainText("新しいメニュー");
  page.on("dialog", (dialog) => void dialog.accept());

  const second = await signInAs(context);
  await page.unrouteAll();
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/ui-fixtures/api/menus")) posts.push(request.url());
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();
  await expect(createForm(page).getByLabel("新しいメニュー名")).toHaveValue("");
  await expect(unsent(page)).toHaveCount(0);
  expect(posts).toEqual([]);
  expect(await menusOf(second.userId)).toEqual([]);

  // Back to the first account: its input is still there and is sent under its own session.
  await context.addCookies([sessionCookieFor(first.token)]);
  await page.reload();
  await expect(createStatus(page)).toHaveAttribute("data-state", "saved");
  expect(await menusOf(first.userId)).toEqual([{ name: "Aさんのメニュー", version: 1 }]);
  expect(await menusOf(second.userId)).toEqual([]);
});

test("two fields of one record saved while offline are both saved once the network is back", async ({ page, context }) => {
  const owner = await signIn(context);
  const menu = await createMenu(page, "朝食");
  await page.goto("/save-fixture");
  const row = page.getByTestId(`menu-${menu.id}`);
  await expect(row.getByLabel("メニュー名")).toHaveValue("朝食");

  await page.route(API_GLOB, (route) => route.abort("internetdisconnected"));
  await row.getByRole("textbox", { name: "メニュー名" }).fill("朝食セット");
  await row.getByRole("textbox", { name: "メモ" }).click();
  await expect(row.getByRole("status").nth(0)).toHaveAttribute("data-state", "networkError");
  await row.getByRole("textbox", { name: "メモ" }).fill("卵 2 個");
  await row.getByRole("textbox", { name: "メニュー名" }).click();
  await expect(row.getByRole("status").nth(1)).toHaveAttribute("data-state", "networkError");
  await expect(unsent(page)).toHaveAccessibleName("未送信の変更が 2 件あります");

  await page.unrouteAll();
  const statuses: number[] = [];
  page.on("response", (res) => {
    if (res.request().method() === "PATCH") statuses.push(res.status());
  });
  await unsent(page).getByRole("button", { name: "すべて再試行" }).click();
  await expect(row.getByRole("status").nth(0)).toHaveAttribute("data-state", "saved");
  await expect(row.getByRole("status").nth(1)).toHaveAttribute("data-state", "saved");
  expect(statuses).toEqual([200, 200]);
  expect(await notesOf(owner)).toEqual([{ name: "朝食セット", note: "卵 2 個", version: 3 }]);
});

test("a changed create after a lost response does not make a second record; it says the first was saved", async ({ page, context }) => {
  const owner = await signIn(context);
  await page.goto("/save-fixture");
  await expect(page.getByRole("heading", { name: "メニューはまだありません" })).toBeVisible();

  let dropped = false;
  await page.route("**/ui-fixtures/api/menus", async (route) => {
    if (route.request().method() !== "POST" || dropped) return route.fallback();
    dropped = true;
    await route.fetch();
    await route.abort("connectionreset");
  });
  const input = createForm(page).getByLabel("新しいメニュー名");
  await input.fill("朝食");
  await createForm(page).getByRole("button", { name: "追加" }).click();
  await expect(createStatus(page)).toHaveAttribute("data-state", "networkError");

  // The user corrects the name and adds again.
  await input.fill("朝食セット");
  await createForm(page).getByRole("button", { name: "追加" }).click();
  await expect(pageErrors(page)).toContainText("前の入力は保存済みのため、新しい入力は保存していません。");
  await expect(page.getByRole("listitem").getByLabel("メニュー名")).toHaveValue("朝食");
  expect(await menusOf(owner)).toEqual([{ name: "朝食", version: 1 }]);
});
