import { randomUUID } from "node:crypto";

import type { BrowserContext, Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { allowlist, expireSessions, sessionCookieFor, signIn, signInAgain } from "../support/login";

/**
 * The admin screen (INV-3, spec 4.4 and 12.1) against the production build:
 * the admin's real session and the real admin API of INV-2. Every test that
 * reads the lists finds its own rows by id or a unique address, because the
 * invites and the allowlist are shared by the whole run.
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

const INVITE_LINK = /^http:\/\/127\.0\.0\.1:\d+\/invite#[A-Za-z0-9_-]{43}$/;

const uniqueEmail = (label: string) => `${label}-${randomUUID()}@steadum.invalid`;

async function signInMember(context: BrowserContext) {
  const email = uniqueEmail("member");
  const member = await signIn(context, { email });
  await allowlist(member.userId, email);
  return member;
}

async function useEnglish(userId: string) {
  await sql`UPDATE profiles SET locale = 'en' WHERE owner_id = ${userId}`;
}

/** An invite issued through the API (as another tab would), with its id and version. */
async function issueInvite(page: Page, email: string | null): Promise<{ id: string; version: number }> {
  const res = await page.request.post("/api/v1/admin/invites", { headers: { origin: process.env.E2E_BASE_URL! }, data: email === null ? {} : { email } });
  expect(res.status()).toBe(201);
  const { invite } = (await res.json()) as { invite: { id: string; version: number } };
  return invite;
}

function inviteRow(page: Page, id: string): Locator {
  return page.locator(`[data-invite-id="${id}"]`);
}

/** The one card of /admin/invites (the page's title names it, DESIGN-9). */
function invitesCard(page: Page): Locator {
  return page.locator("#main .ui-card");
}

/** The one card of /admin/allowlist. */
function allowlistCard(page: Page): Locator {
  return page.locator("#main .ui-card");
}

/** What a visitor can tell of a page: status, title, the visible text, and whether the app frame is there. */
async function appearance(page: Page, path: string) {
  const response = await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return {
    status: response?.status(),
    url: new URL(page.url()).pathname === path ? "same" : new URL(page.url()).pathname,
    title: await page.title(),
    text: await page.locator("body").innerText(),
    navigations: await page.getByRole("navigation").count(),
  };
}

/** The HTML and every script a screen loads (from a cold cache), once `ready` shows. */
async function whatLoads(page: Page, path: string, ready: Locator) {
  const scripts: Promise<{ url: string; body: string }>[] = [];
  const listener = (response: import("@playwright/test").Response) => {
    if (response.request().resourceType() === "script") scripts.push(response.text().then((body) => ({ url: response.url(), body })));
  };
  page.on("response", listener);
  await page.goto(path);
  await expect(ready).toBeVisible();
  await page.waitForLoadState("networkidle");
  page.off("response", listener);
  return { html: await (await page.request.get(path)).text(), scripts: await Promise.all(scripts) };
}

/**
 * What of the admin console a loaded page carries: its address, its API, its words. The console
 * link's word is looked for as markup (`>管理<`, `"管理"`): the bare word is inside other words
 * every page may carry (the policy's 管理者).
 */
const NEEDLES = ["/api/v1/admin", "/admin", "招待リンクを発行", "お知らせを作成", "お知らせ一覧へ戻る", "Create news", "管理のメニュー", ">管理<", '"管理"', "Create invite link", "Admin sections", ">Admin<", '"Admin"'];
function leaks({ html, scripts }: { html: string; scripts: { url: string; body: string }[] }): string[] {
  const found: string[] = [];
  for (const needle of NEEDLES) {
    if (html.includes(needle)) found.push(`html: ${needle}`);
    for (const script of scripts) if (script.body.includes(needle)) found.push(`script ${new URL(script.url).pathname}: ${needle}`);
  }
  return found;
}

/** Every address of the console (DESIGN-9), the later sections' (NEWS-2) and an unknown one under it included. */
const CONSOLE_PATHS = ["/admin", "/admin/invites", "/admin/allowlist", "/admin/news", "/admin/news/new", `/admin/news/${randomUUID()}`, "/admin/no-such-section"];

/** The console link in the top bar's right group (below 1024px) and the 管理 row in the sidebar foot (from 1024px). */
const topBarLink = (page: Page) => page.locator(".ui-mobile-header .ui-mobile-header__end").getByRole("link", { name: "管理", exact: true });
const footRow = (page: Page) => page.locator(".ui-sidebar .ui-sidebar__foot").getByRole("link", { name: "管理", exact: true });

test.describe("who can reach the admin console (spec 4.4, DESIGN-9)", () => {
  test("the admin opens it from the top bar on a phone: /admin goes to 招待, with the console's own navigation", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(context);
    await page.goto("/today");
    const link = topBarLink(page);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/admin");
    await expect(link).not.toHaveAttribute("aria-current");
    await link.click();
    await expect(page).toHaveURL(/\/admin\/invites$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("招待リンク");
    await expect(page).toHaveTitle("招待リンク | Steadum");
    // The console's sections, 招待 current; no area of the five is current, the console link is.
    const sections = page.getByRole("navigation", { name: "管理のメニュー" });
    await expect(sections.getByRole("link")).toHaveText(["招待", "許可リスト", "お知らせ"]);
    await expect(sections.getByRole("link", { name: "招待" })).toHaveAttribute("aria-current", "page");
    for (const nav of await page.getByRole("navigation", { name: "メインナビゲーション" }).all()) await expect(nav.locator("a[aria-current]")).toHaveCount(0);
    await expect(topBarLink(page)).toHaveAttribute("aria-current", "true");
    // No way back to Settings: the chrome is always there.
    await expect(page.getByRole("link", { name: "設定へ戻る" })).toHaveCount(0);

    await sections.getByRole("link", { name: "許可リスト" }).click();
    await expect(page).toHaveURL(/\/admin\/allowlist$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("許可リスト");
    await expect(page).toHaveTitle("許可リスト | Steadum");
    await expect(sections.getByRole("link", { name: "許可リスト" })).toHaveAttribute("aria-current", "page");
    await expect(topBarLink(page)).toHaveAttribute("aria-current", "true");
    // The address itself goes to the first section.
    const response = await page.goto("/admin/invites");
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(/\/admin\/invites$/);
  });

  test("the admin opens it from the 管理 row at the foot of the sidebar on a desktop", async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signIn(context);
    await page.goto("/settings");
    const row = footRow(page);
    await expect(row).toBeVisible();
    await expect(row).toHaveText("管理");
    await row.click();
    await expect(page).toHaveURL(/\/admin\/invites$/);
    await expect(footRow(page)).toHaveAttribute("aria-current", "true");
    await expect(page.locator(".ui-sidebar nav a[aria-current]")).toHaveCount(0);
  });

  test("the console link shows a focus outline when reached with Tab, current or not, in the top bar and the sidebar foot", async ({ page, context }) => {
    await signIn(context);
    for (const [width, path, current] of [[390, "/today", false], [390, "/admin/invites", true], [1280, "/today", false], [1280, "/admin/allowlist", true]] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const link = width < 1024 ? topBarLink(page) : footRow(page);
      let reached = false;
      for (let i = 0; i < 40 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await link.evaluate((el) => el === document.activeElement);
      }
      expect(reached, `${width}px ${path}`).toBe(true);
      const outline = await link.evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`);
      expect(outline, `${width}px ${path}`).not.toMatch(/^none|\b0px$/);
      if (current) await expect(link).toHaveAttribute("aria-current", "true");
      else await expect(link).not.toHaveAttribute("aria-current");
    }
  });

  test("Settings has no 管理 row, for the admin either", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/settings");
    await expect(page.locator("#main .ui-list-row")).toHaveCount(6);
    await expect(page.locator("#main").getByRole("link", { name: "管理", exact: true })).toHaveCount(0);
    await expect(page.locator('#main a[href="/admin"]')).toHaveCount(0);
  });

  // The chrome is on every screen (DESIGN-9): Today and Workouts are read too, beside Settings.
  test("Settings shows a signed-in account that is not the admin no admin entry, in the list or any Settings page, its HTML or any script it loads", async ({ page, context }) => {
    await signInMember(context);
    const paths: Array<[string, Locator]> = [
      ["/today", page.getByRole("heading", { level: 1 })],
      ["/workouts", page.getByRole("heading", { level: 1 })],
      ["/settings", page.locator("#main .ui-list-row").nth(5)],
      ...["/settings/locale", "/settings/metabolism", "/settings/guide", "/settings/account", "/settings/export", "/settings/delete-account"].map(
        (path) => [path, page.getByRole("heading", { level: 1 })] as [string, Locator],
      ),
    ];
    for (const [path, ready] of paths) {
      const loaded = await whatLoads(page, path, ready);
      expect(loaded.scripts.length, path).toBeGreaterThan(3);
      expect(leaks(loaded), path).toEqual([]);
      await expect(page.locator('a[href^="/admin"]'), path).toHaveCount(0);
      // The slots are there and empty: the top bar's right group holds nothing, the sidebar has no foot.
      await expect(page.locator(".ui-mobile-header__end > *"), path).toHaveCount(0);
      await expect(page.locator(".ui-sidebar__foot"), path).toHaveCount(0);
    }
  });

  test("the leak check finds the admin screen where it is: the admin's own /admin and Settings", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(context);
    // Settings (and every screen) carries the console link in the admin's chrome.
    const settings = await whatLoads(page, "/settings", topBarLink(page));
    expect(leaks(settings)).toEqual(expect.arrayContaining(["html: /admin", 'html: "管理"', "html: >管理<"]));
    const today = await whatLoads(page, "/today", topBarLink(page));
    expect(leaks(today)).toContain("html: /admin");
    // /admin (its first section) loads the console's own scripts.
    const invites = await whatLoads(page, "/admin", page.locator("#main .ui-card"));
    expect(leaks(invites).some((found) => found.startsWith("script") && found.endsWith("/api/v1/admin"))).toBe(true);
    expect(leaks(invites)).toContain("html: 管理のメニュー");
    // The news words (NEWS-2) are on the admin's news pages, in both languages, so finding none elsewhere means something.
    const news = await whatLoads(page, "/admin/news/new", page.locator("#main .ui-card").first());
    expect(leaks(news)).toEqual(expect.arrayContaining(["html: お知らせを作成", "html: お知らせ一覧へ戻る"]));
    const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() }, data: { version: 1, locale: "en" } });
    expect(res.ok()).toBe(true);
    const newsEn = await whatLoads(page, "/admin/news", page.locator("#main .ui-card").first());
    expect(leaks(newsEn)).toContain("html: Create news");
  });

  test("a signed-in account that is not the admin gets for /admin exactly what an unknown address gets", async ({ page, context }) => {
    await signInMember(context);
    const unknown = await appearance(page, `/no-such-page-${randomUUID().slice(0, 8)}`);
    expect(unknown.status).toBe(404);
    for (const path of CONSOLE_PATHS) {
      const admin = await appearance(page, path);
      expect(admin, path).toEqual(unknown);
      // Nothing of the console reached the page, the title included.
      expect(admin.title, path).not.toMatch(/管理|招待|許可リスト/);
    }
  });

  test("signed out, or with an expired session, /admin answers as an unknown address", async ({ page, context }) => {
    const unknownPath = `/no-such-page-${randomUUID().slice(0, 8)}`;
    const signedOut = await appearance(page, unknownPath);
    expect(signedOut.status).toBe(404);
    for (const path of CONSOLE_PATHS) expect(await appearance(page, path), path).toEqual(signedOut);

    // The admin's own account, signed out by expiry: still nothing to tell the console apart.
    const admin = await signIn(context);
    await expireSessions(admin.userId);
    const expired = await appearance(page, unknownPath);
    for (const path of CONSOLE_PATHS) expect(await appearance(page, path), path).toEqual(expired);
  });
});

test("with the database down, a session at /admin gets the app's connection error with a retry, as on every screen", async ({ browser }) => {
  const base = process.env.E2E_DB_DOWN_BASE_URL!;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    // Any session cookie: the server cannot check it.
    await context.addCookies([sessionCookieFor("x".repeat(43), base)]);
    for (const path of ["/settings", "/admin", "/admin/invites", "/admin/allowlist"]) {
      await page.goto(base + path);
      await expect(page.locator(".session-unavailable .ui-unavailable")).toBeVisible();
      await expect(page.getByRole("button", { name: "再試行" })).toBeVisible();
    }
  } finally {
    await context.close();
  }
});

test.describe("invite links", () => {
  test("creates a link for any address, shows it once with a copy button, and lists it as active", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await signIn(context);
    await page.goto("/admin/invites");
    await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
    const dialog = page.getByRole("dialog", { name: "招待リンクを発行" });
    await expect(dialog.getByLabel("メールアドレス(任意)")).toBeVisible();
    const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/admin/invites") && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "発行する" }).click();
    const { invite, path } = (await (await created).json()) as { invite: { id: string }; path: string };

    const shown = page.getByRole("dialog", { name: "招待リンクを発行しました" });
    const link = shown.getByLabel("招待リンク", { exact: true });
    await expect(link).toHaveValue(INVITE_LINK);
    expect(await link.inputValue()).toBe(`${process.env.E2E_BASE_URL}${path}`);
    await expect(shown.getByText("このリンクは今だけ表示されます")).toBeVisible();
    await shown.getByRole("button", { name: "コピー" }).click();
    await expect(shown.getByRole("status")).toHaveText("✓コピーしました");
    await expect(shown.getByRole("status")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await link.inputValue());

    await shown.getByRole("button", { name: "完了" }).click();
    await expect(shown).toHaveCount(0);
    // The closed dialog leaves the page after its exit.
    await expect(page.locator("dialog")).toHaveCount(0);
    // Opened again, the dialog starts empty: the last link is not kept for later.
    await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
    const again = page.getByRole("dialog", { name: "招待リンクを発行" });
    await expect(again.getByLabel("メールアドレス(任意)")).toHaveValue("");
    await expect(again.locator("input[readonly]")).toHaveCount(0);
    await again.getByRole("button", { name: "閉じる" }).click();
    await expect(page.locator("dialog")).toHaveCount(0);
    const row = inviteRow(page, invite.id);
    await expect(row).toBeVisible();
    await expect(row.locator(".ui-list-row__title")).toHaveText("宛先指定なし");
    await expect(row.getByText("有効", { exact: true })).toBeVisible();
    // The token is gone from the page once the dialog is closed, and a reload never brings it back.
    const token = path.split("#")[1]!;
    expect(await page.content()).not.toContain(token);
    await page.reload();
    await expect(inviteRow(page, invite.id)).toBeVisible();
    expect(await page.content()).not.toContain(token);
  });

  test("binds a link to an address; a malformed address is refused next to the field and kept", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/admin/invites");
    await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
    const dialog = page.getByRole("dialog", { name: "招待リンクを発行" });
    const field = dialog.getByLabel("メールアドレス(任意)");
    await field.fill("not-an-address");
    await dialog.getByRole("button", { name: "発行する" }).click();
    await expect(dialog.getByText("メールアドレスの形式で入力してください")).toBeVisible();
    await expect(field).toHaveValue("not-an-address");
    await expect(field).toHaveAttribute("aria-invalid", "true");

    const email = uniqueEmail("Bound");
    await field.fill(email);
    await dialog.getByRole("button", { name: "発行する" }).click();
    const shown = page.getByRole("dialog", { name: "招待リンクを発行しました" });
    await expect(shown.getByLabel("招待リンク", { exact: true })).toHaveValue(INVITE_LINK);
    await expect(shown.getByText(email.toLowerCase())).toBeVisible();
    await shown.getByRole("button", { name: "完了" }).click();
    const row = invitesCard(page).getByRole("listitem").filter({ hasText: email.toLowerCase() });
    await expect(row.locator(".ui-list-row__title")).toHaveText(email.toLowerCase());
    await expect(row.getByText("有効", { exact: true })).toBeVisible();
  });

  test("a create whose answer is lost keeps the address, lists the link it may have issued, and is retried from the one button", async ({ page, context }) => {
    await signIn(context);
    await page.goto("/admin/invites");
    await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
    const dialog = page.getByRole("dialog", { name: "招待リンクを発行" });
    const email = uniqueEmail("retry");
    await dialog.getByLabel("メールアドレス(任意)").fill(email);
    // The server issues the link; its answer never arrives.
    await page.route("**/api/v1/admin/invites", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch();
      await route.abort("internetdisconnected");
    });
    await dialog.getByRole("button", { name: "発行する" }).click();
    const status = dialog.locator(".ui-save-status");
    await expect(status).toHaveAttribute("data-state", "networkError");
    await expect(status).toHaveText("!発行できませんでした通信が回復したら再試行してください。");
    await expect(status).toBeVisible();
    await expect(dialog.getByLabel("メールアドレス(任意)")).toHaveValue(email);
    // One way to try again: the submit button, which says so.
    await expect(dialog.getByRole("button", { name: "再試行" })).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "発行する" })).toHaveCount(0);
    // The link the lost answer carried is listed, so it can be revoked.
    await expect(invitesCard(page).getByRole("listitem").filter({ hasText: email })).toHaveCount(1);
    await page.unroute("**/api/v1/admin/invites");
    await dialog.getByRole("button", { name: "再試行" }).click();
    await expect(page.getByRole("dialog", { name: "招待リンクを発行しました" }).getByLabel("招待リンク", { exact: true })).toHaveValue(INVITE_LINK);
  });

  for (const [answer, state, text, button] of [
    [{ status: 409, json: { error: { code: "conflict", message: "x" } } }, "networkError", "!発行できませんでしたほかの操作と重なりました(再試行してください)", "再試行"],
    [{ status: 429, json: { error: { code: "rate_limited", message: "x" } } }, "networkError", "!発行できませんでした操作が多すぎます(少し待ってから再試行してください)", "再試行"],
    // A refusal of something other than the address: nothing on screen to fix, and no retry that could pass.
    [{ status: 422, json: { error: { code: "validation_failed", message: "x", fields: { note: "x" } } } }, "validationError", "!発行できませんでしたこの内容では発行できません(再読み込みしてやり直してください)", "発行する"],
  ] as const) {
    test(`a create answered ${answer.status} says why in its own words, not "no connection", and keeps the address`, async ({ page, context }) => {
      await signIn(context);
      await page.goto("/admin/invites");
      await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
      const dialog = page.getByRole("dialog", { name: "招待リンクを発行" });
      const field = dialog.getByLabel("メールアドレス(任意)");
      const email = uniqueEmail("refused");
      await field.fill(email);
      await page.route("**/api/v1/admin/invites", (route) => (route.request().method() === "POST" ? route.fulfill(answer) : route.fallback()));
      await dialog.getByRole("button", { name: "発行する" }).click();
      const status = dialog.locator(".ui-save-status");
      await expect(status).toHaveAttribute("data-state", state);
      await expect(status).toHaveText(text);
      await expect(status).toBeVisible();
      await expect(field).toHaveValue(email);
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
      await expect(dialog.locator('button[type="submit"]')).toHaveText(button);
    });
  }

  test("after the session expired, a create or a revoke goes to the login screen asking to sign in again", async ({ page, context }) => {
    const admin = await signIn(context);
    const email = uniqueEmail("expiry");
    const invite = await issueInvite(page, email);
    await page.goto("/admin/invites");
    await expect(inviteRow(page, invite.id)).toBeVisible();
    await expireSessions(admin.userId);
    await inviteRow(page, invite.id).getByRole("button", { name: `${email}の招待リンクを取り消す` }).click();
    await page.getByRole("dialog", { name: "招待リンクを取り消しますか" }).getByRole("button", { name: "取り消す" }).click();
    await expect(page).toHaveURL(/\/login\?reason=expired$/);
    const [row] = await sql<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM invites WHERE id = ${invite.id}`;
    expect(row!.revoked_at).toBeNull();

    await signInAgain(context, admin.userId, admin.email);
    await page.goto("/admin/invites");
    await expect(inviteRow(page, invite.id)).toBeVisible();
    await expireSessions(admin.userId);
    await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
    await page.getByRole("dialog", { name: "招待リンクを発行" }).getByRole("button", { name: "発行する" }).click();
    await expect(page).toHaveURL(/\/login\?reason=expired$/);
  });

  test("a copy the browser refuses says so and selects the link for copying by hand", async ({ page, context }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) } });
    });
    await signIn(context);
    await page.goto("/admin/invites");
    await page.getByRole("button", { name: "招待リンクを発行" }).first().click();
    await page.getByRole("dialog", { name: "招待リンクを発行" }).getByRole("button", { name: "発行する" }).click();
    const shown = page.getByRole("dialog", { name: "招待リンクを発行しました" });
    const link = shown.getByLabel("招待リンク", { exact: true });
    await expect(link).toHaveValue(INVITE_LINK);
    await shown.getByRole("button", { name: "コピー" }).click();
    // The shared failure mark (!), as every outcome the admin has to act on.
    const status = shown.getByRole("status");
    await expect(status).toHaveText("!コピーできませんでしたリンクを選択してコピーしてください");
    await expect(status.locator(".ui-save-status__glyph")).toHaveText("!");
    await expect(status).toBeVisible();
    await expect(link).toBeFocused();
    const selected = await link.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0));
    expect(selected).toBe(await link.inputValue());
  });

  test("revokes an active link after a confirmation that names it; cancel keeps it", async ({ page, context }) => {
    await signIn(context);
    const email = uniqueEmail("revoke");
    const other = await issueInvite(page, uniqueEmail("keep"));
    const invite = await issueInvite(page, email);
    await page.goto("/admin/invites");
    const row = inviteRow(page, invite.id);
    const revoke = row.getByRole("button", { name: `${email}の招待リンクを取り消す` });

    await revoke.click();
    let confirm = page.getByRole("dialog", { name: "招待リンクを取り消しますか" });
    await expect(confirm).toContainText(email);
    await confirm.getByRole("button", { name: "キャンセル" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(row.getByText("有効", { exact: true })).toBeVisible();
    const [before] = await sql<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM invites WHERE id = ${invite.id}`;
    expect(before!.revoked_at).toBeNull();

    await revoke.click();
    confirm = page.getByRole("dialog", { name: "招待リンクを取り消しますか" });
    await confirm.getByRole("button", { name: "取り消す" }).click();
    await expect(row.locator(".ui-badge")).toHaveText("取り消し済み");
    await expect(row.locator(".ui-badge")).toBeVisible();
    // The badge says it; no second line repeats it.
    await expect(row.locator(".ui-save-status")).toHaveAttribute("data-state", "idle");
    await expect(row.locator(".ui-save-status")).toHaveText("");
    await expect(row.getByRole("button", { name: /取り消す/ })).toHaveCount(0);
    // The revoke button is gone: focus is on the row (read with its badge), not lost to <body>.
    await expect(row).toBeFocused();
    const [after] = await sql<{ revoked_at: Date | null; version: number }[]>`SELECT revoked_at, version FROM invites WHERE id = ${invite.id}`;
    expect(after!.revoked_at).not.toBeNull();
    expect(after!.version).toBe(invite.version + 1);
    const [kept] = await sql<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM invites WHERE id = ${other.id}`;
    expect(kept!.revoked_at).toBeNull();
    await expect(inviteRow(page, other.id).getByText("有効", { exact: true })).toBeVisible();
  });

  test("a revoke refused because the link was used meanwhile says so and shows the link as used", async ({ page, context }) => {
    await signIn(context);
    const email = uniqueEmail("used");
    const invite = await issueInvite(page, email);
    await page.goto("/admin/invites");
    const row = inviteRow(page, invite.id);
    await expect(row.getByText("有効", { exact: true })).toBeVisible();
    // Someone signs up with it in the meantime.
    const user = await signIn(await page.context().browser()!.newContext(), { email });
    await sql`UPDATE invites SET used_at = now(), used_by = ${user.userId}, version = version + 1 WHERE id = ${invite.id}`;

    await row.getByRole("button", { name: `${email}の招待リンクを取り消す` }).click();
    await page.getByRole("dialog", { name: "招待リンクを取り消しますか" }).getByRole("button", { name: "取り消す" }).click();
    const status = row.locator(".ui-save-status");
    await expect(status).toHaveAttribute("data-state", "conflict");
    await expect(status).toHaveText("⇄ほかの操作で更新されています");
    await expect(row.locator(".ui-badge")).toHaveText("使用済み");
    await expect(row).toBeFocused();
    await expect(row.getByRole("button", { name: /取り消す/ })).toHaveCount(0);
    const [after] = await sql<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM invites WHERE id = ${invite.id}`;
    expect(after!.revoked_at).toBeNull();
  });

  test("a revoke that gets no answer offers a retry, which revokes", async ({ page, context }) => {
    await signIn(context);
    const email = uniqueEmail("offline");
    const invite = await issueInvite(page, email);
    await page.goto("/admin/invites");
    const row = inviteRow(page, invite.id);
    const keys: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/v1/admin/invites/${invite.id}`, async (route) => {
      keys.push(route.request().headers()["idempotency-key"] ?? "");
      if (keys.length === 1) return route.abort("internetdisconnected");
      await held;
      return route.fallback();
    });
    await row.getByRole("button", { name: `${email}の招待リンクを取り消す` }).click();
    await page.getByRole("dialog", { name: "招待リンクを取り消しますか" }).getByRole("button", { name: "取り消す" }).click();
    const status = row.locator(".ui-save-status");
    await expect(status).toHaveAttribute("data-state", "networkError");
    // A revoke keeps no input: the line says what failed, not the save's "input is kept".
    await expect(status).toHaveText("!取り消せませんでした通信が回復したら再試行してください。再試行");
    await expect(status).toBeVisible();
    await expect(row.locator(".ui-badge")).toHaveText("有効");
    // The one action is the retry in the state line, and it has the focus.
    const retry = status.getByRole("button", { name: `${email}を再試行` });
    await expect(retry).toBeFocused();
    await expect(row.getByRole("button")).toHaveCount(1);
    await retry.click();
    await expect(status).toHaveAttribute("data-state", "saving");
    // The glyph is the one "…": the words carry none of their own (FIX-16 review).
    await expect(status).toHaveText("…取り消し中");
    release();
    await expect(row.locator(".ui-badge")).toHaveText("取り消し済み");
    // The retry is the same request: the same Idempotency-Key.
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  test("used, expired and revoked links are listed with their state and no revoke button", async ({ page, context }) => {
    await signIn(context);
    const [expired, revoked] = [await issueInvite(page, uniqueEmail("expired")), await issueInvite(page, uniqueEmail("revoked"))];
    await sql`UPDATE invites SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE id = ${expired.id}`;
    await sql`UPDATE invites SET revoked_at = now(), version = version + 1 WHERE id = ${revoked.id}`;
    await page.goto("/admin/invites");
    await expect(inviteRow(page, expired.id).getByText("期限切れ", { exact: true })).toBeVisible();
    await expect(inviteRow(page, revoked.id).getByText("取り消し済み", { exact: true })).toBeVisible();
    for (const id of [expired.id, revoked.id]) await expect(inviteRow(page, id).getByRole("button")).toHaveCount(0);
  });
});

test.describe("the allowlist", () => {
  test("lists each allowlisted account by its address and registration date only", async ({ page, context }) => {
    await signIn(context);
    const memberContext = await page.context().browser()!.newContext();
    const email = uniqueEmail("listed");
    const member = await signIn(memberContext, { email });
    await allowlist(member.userId, email);
    await sql`UPDATE allowed_accounts SET created_at = '2026-03-04T03:00:00Z' WHERE owner_id = ${member.userId}`;
    await memberContext.close();
    await page.goto("/admin/allowlist");
    const list = allowlistCard(page);
    const row = list.getByRole("listitem").filter({ hasText: email });
    await expect(row).toHaveText(`${email}登録 2026/03/04`);
    await expect(row.getByRole("button")).toHaveCount(0);
    await expect(row.getByRole("link")).toHaveCount(0);
  });
});

test.describe("dates in the admin's time zone, not the browser's", () => {
  test.use({ timezoneId: "Pacific/Pago_Pago" });

  test("a registration just after midnight in the profile's zone shows that zone's date", async ({ page, context }) => {
    const admin = await signIn(context);
    await sql`UPDATE profiles SET timezone = 'Pacific/Kiritimati' WHERE owner_id = ${admin.userId}`;
    const memberContext = await page.context().browser()!.newContext();
    const email = uniqueEmail("zone");
    const member = await signIn(memberContext, { email });
    await memberContext.close();
    await allowlist(member.userId, email);
    // 00:30 on 4 March in Kiritimati (UTC+14); still 3 March in UTC and in the browser's Pago Pago (UTC-11).
    await sql`UPDATE allowed_accounts SET created_at = '2026-03-03T10:30:00Z' WHERE owner_id = ${member.userId}`;
    await page.goto("/admin/allowlist");
    const row = allowlistCard(page).getByRole("listitem").filter({ hasText: email });
    await expect(row.locator(".ui-list-row__meta")).toHaveText("登録 2026/03/04");
  });
});

test.describe("read states", () => {
  test("lists that cannot be read show the shared unavailable state with a retry", async ({ page, context }) => {
    const admin = await signIn(context);
    // Something to list in each card once the retry succeeds.
    await issueInvite(page, null);
    await allowlist(admin.userId, admin.email);
    let fail = true;
    await page.route("**/api/v1/admin/**", (route) => (fail && route.request().method() === "GET" ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "x" } } }) : route.fallback()));
    // Each section retries its own list.
    for (const path of ["/admin/invites", "/admin/allowlist"]) {
      fail = true;
      await page.goto(path);
      const unavailable = page.locator("#main .ui-unavailable");
      await expect(unavailable, path).toHaveCount(1);
      await expect(unavailable, path).toBeVisible();
      fail = false;
      await unavailable.getByRole("button", { name: "再試行" }).click();
      await expect(unavailable, path).toHaveCount(0);
      await expect(page.locator("#main .ui-card").getByRole("list"), path).toBeVisible();
    }
  });

  test("empty lists show a heading; the way to create a link is the screen's primary, not a copy in the empty state", async ({ page, context }) => {
    await signIn(context);
    await page.route("**/api/v1/admin/invites", (route) => (route.request().method() === "GET" ? route.fulfill({ json: { invites: [] } }) : route.fallback()));
    await page.route("**/api/v1/admin/allowlist", (route) => route.fulfill({ json: { accounts: [] } }));
    await page.goto("/admin/allowlist");
    await expect(allowlistCard(page).getByRole("heading", { name: "登録済みのアカウントはありません" })).toBeVisible();
    await page.goto("/admin/invites");
    await expect(invitesCard(page).getByRole("heading", { name: "招待リンクはまだありません" })).toBeVisible();
    // FIX-27: the empty state does not repeat the floating 「招待リンクを発行」.
    await expect(invitesCard(page).getByRole("button", { name: "招待リンクを発行" })).toHaveCount(0);
    await page.locator("#main .ui-floating-action").getByText("招待リンクを発行").click();
    await expect(page.getByRole("dialog", { name: "招待リンクを発行" })).toBeVisible();
  });
});

test.describe("English", () => {
  test("the screen, the dialog and the states read in English", async ({ page, context }) => {
    const admin = await signIn(context);
    await useEnglish(admin.userId);
    const email = uniqueEmail("en");
    const invite = await issueInvite(page, email);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings");
    await page.locator(".ui-mobile-header__end").getByRole("link", { name: "Admin", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/invites$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Invite links");
    await expect(page).toHaveTitle("Invite links | Steadum");
    await expect(page.getByRole("navigation", { name: "Admin sections" }).getByRole("link")).toHaveText(["Invites", "Allowlist", "News"]);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator(".ui-sidebar__foot").getByRole("link", { name: "Admin", exact: true })).toHaveAttribute("aria-current", "true");
    const row = inviteRow(page, invite.id);
    await expect(row.locator(".ui-badge")).toHaveText("Active");
    await row.getByRole("button", { name: `Revoke the invite link for ${email}` }).click();
    await page.getByRole("dialog", { name: "Revoke this invite link?" }).getByRole("button", { name: "Revoke" }).click();
    await expect(row.locator(".ui-badge")).toHaveText("Revoked");
    await page.getByRole("button", { name: "Create invite link" }).first().click();
    await page.getByRole("dialog", { name: "Create invite link" }).getByRole("button", { name: "Create" }).click();
    const shown = page.getByRole("dialog", { name: "Invite link created" });
    await expect(shown.getByLabel("Invite link", { exact: true })).toHaveValue(INVITE_LINK);
    await expect(shown.getByText("This link is shown only now")).toBeVisible();
    await shown.getByRole("button", { name: "Done" }).click();
    await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Allowlist" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Allowlist");
    await expect(page).toHaveTitle("Allowlist | Steadum");
  });

  test("failed revokes and creates read in English, in their own words", async ({ page, context }) => {
    const admin = await signIn(context);
    await useEnglish(admin.userId);
    const email = uniqueEmail("en-fail");
    const invite = await issueInvite(page, email);
    await page.goto("/admin/invites");
    const row = inviteRow(page, invite.id);
    await page.route(`**/api/v1/admin/invites/${invite.id}`, (route) => route.abort("internetdisconnected"));
    await row.getByRole("button", { name: `Revoke the invite link for ${email}` }).click();
    await page.getByRole("dialog", { name: "Revoke this invite link?" }).getByRole("button", { name: "Revoke" }).click();
    const status = row.locator(".ui-save-status");
    await expect(status).toHaveText("!Couldn't revokeRetry once you are back online.Retry");
    await expect(status).toBeVisible();

    await page.route("**/api/v1/admin/invites", (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 429, json: { error: { code: "rate_limited", message: "x" } } }) : route.fallback(),
    );
    await page.getByRole("button", { name: "Create invite link" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Create invite link" });
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog.locator(".ui-save-status")).toHaveText("!Couldn't create the linkToo many requests (wait a moment, then retry)");
    await expect(dialog.locator(".ui-save-status")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});
