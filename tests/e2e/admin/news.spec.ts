import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";
import postgres from "postgres";

import { adminUrl } from "../../support/test-database";
import { expect, test } from "../fixtures";
import { signIn } from "../support/login";

/**
 * Admin news authoring (NEWS-2, spec 4.4, DESIGN-9) against the production build: the admin's
 * real session and the real admin news API of NEWS-1. News items are shared by the whole run,
 * so each test finds its own rows by a unique tag in their titles and removes them at the end.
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

// The browser is in another zone than the admin's (the profile's Asia/Tokyo): every time on the form is the profile's.
test.use({ timezoneId: "America/New_York" });

const TZ = "Asia/Tokyo";
const tokyoDate = (instant: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(instant);
const DAY_MS = 24 * 60 * 60 * 1000;

/** A tag unique to one test, put in every title it writes; its rows are deleted afterwards. */
function tagged() {
  const tag = `t${randomUUID().slice(0, 8)}`;
  return { tag, title: (name: string) => `${name} ${tag}` };
}

const tags: string[] = [];
test.afterEach(async () => {
  for (const tag of tags.splice(0)) await sql`DELETE FROM news_items WHERE title_ja LIKE ${`%${tag}%`}`;
});

type Item = { id: string; version: number; publishedAt: string | null; titleJa: string };

const headers = () => ({ origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() });

/** An item written through the API (as another tab would). */
async function createNews(page: Page, data: { titleJa: string; bodyJa?: string; publishedAt: string | null; titleEn?: string; bodyEn?: string }): Promise<Item> {
  const res = await page.request.post("/api/v1/admin/news", { headers: headers(), data: { bodyJa: "本文", ...data } });
  expect(res.status()).toBe(201);
  return (await res.json()) as Item;
}

/** What users are shown (`GET /api/v1/news`), read as the admin, who is a user too. */
async function userNewsIds(page: Page): Promise<string[]> {
  const res = await page.request.get("/api/v1/news");
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { items: { id: string }[] }).items.map((item) => item.id);
}

async function useEnglish(page: Page) {
  const res = await page.request.patch("/api/v1/profile", { headers: headers(), data: { version: 1, locale: "en" } });
  expect(res.ok()).toBe(true);
}

const card = (page: Page, name: string): Locator => page.locator("#main .ui-card").filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });

test.describe("the news list (DESIGN-9)", () => {
  for (const [locale, width] of [["ja", 390], ["en", 1280]] as const) {
    test(`${locale} at ${width}px: drafts, then scheduled, then published, each with its state in words`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(context);
      if (locale === "en") await useEnglish(page);
      const { tag, title } = tagged();
      tags.push(tag);
      const now = Date.now();
      const published = await createNews(page, { titleJa: title("公開1"), publishedAt: "now" });
      const draftOld = await createNews(page, { titleJa: title("下書き古"), publishedAt: null });
      const later = await createNews(page, { titleJa: title("予約遅"), publishedAt: new Date(now + 3 * DAY_MS).toISOString() });
      const soon = await createNews(page, { titleJa: title("予約早"), publishedAt: new Date(now + DAY_MS).toISOString() });
      const draftNew = await createNews(page, { titleJa: title("下書き新"), publishedAt: null });

      await page.goto("/admin/news");
      const sections = page.getByRole("navigation", { name: locale === "ja" ? "管理のメニュー" : "Admin sections" });
      await expect(sections.getByRole("link")).toHaveText(locale === "ja" ? ["招待", "許可リスト", "お知らせ"] : ["Invites", "Allowlist", "News"]);
      await expect(sections.getByRole("link", { name: locale === "ja" ? "お知らせ" : "News" })).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(locale === "ja" ? "お知らせ" : "News");
      await expect(page).toHaveTitle(locale === "ja" ? "お知らせ | Steadum" : "News | Steadum");

      const rows = page.locator("#main .ui-list-row").filter({ hasText: tag });
      await expect(rows).toHaveCount(5);
      const order = [draftNew, draftOld, soon, later, published];
      expect(await rows.evaluateAll((list) => list.map((row) => row.getAttribute("data-news-id")))).toEqual(order.map((item) => item.id));
      const words = locale === "ja" ? { draft: "下書き", scheduled: "予約", published: "✓ 公開中" } : { draft: "Draft", scheduled: "Scheduled", published: "✓ Published" };
      const expected = [words.draft, words.draft, words.scheduled, words.scheduled, words.published];
      for (const [index, word] of expected.entries()) {
        const badge = rows.nth(index).locator(".ui-badge");
        await expect(badge).toHaveText(word);
        await expect(badge).toBeVisible();
      }
      // The publish time in the admin's zone, not the browser's; drafts have none.
      const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: TZ });
      await expect(rows.nth(2).locator(".ui-list-row__meta")).toHaveText(format.format(new Date(soon.publishedAt!)));
      await expect(rows.nth(0).locator(".ui-list-row__meta")).toHaveCount(0);
      // Each row opens its item.
      await rows.nth(2).getByRole("link").click();
      await expect(page).toHaveURL(new RegExp(`/admin/news/${soon.id}$`));
      await expect(page.getByTestId("news-saved-state").locator(".ui-badge")).toHaveText(words.scheduled);
      await expect(page.locator(".adm-news-saved__when")).toHaveText(format.format(new Date(soon.publishedAt!)));
    });
  }

  test("the create button opens an empty form, 下書き chosen", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(context);
    await page.goto("/admin/news");
    await page.getByRole("link", { name: "お知らせを作成" }).click();
    await expect(page).toHaveURL(/\/admin\/news\/new$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("お知らせを作成");
    await expect(page).toHaveTitle("お知らせを作成 | Steadum");
    await expect(page.getByRole("link", { name: "お知らせ一覧へ戻る" })).toHaveAttribute("href", "/admin/news");
    await expect(page.getByRole("radio", { name: "下書き" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("news-when")).toHaveCount(0);
    await expect(card(page, "削除")).toHaveCount(0);
  });
});

test.describe("writing news", () => {
  test("a new item with an empty 公開日時 is published when saved, and users see it", async ({ page, context }) => {
    await signIn(context);
    const { tag, title } = tagged();
    tags.push(tag);
    await page.goto("/admin/news/new");
    const ja = card(page, "日本語");
    await ja.getByLabel("タイトル", { exact: true }).fill(title("公開テスト"));
    await ja.getByLabel("本文", { exact: true }).fill("本文です\n\n- 一つ目");
    await expect(ja.getByText("空行で段落、「- 」で箇条書き")).toBeVisible();
    await page.getByRole("radio", { name: "公開" }).click();
    const when = page.getByRole("group", { name: `公開日時 (${TZ})` });
    await expect(when.getByLabel("公開日", { exact: true })).toHaveValue("");
    await expect(page.getByText("空欄なら保存した時点で公開")).toBeVisible();
    const before = Date.now();
    const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/admin/news") && r.request().method() === "POST");
    await page.getByRole("button", { name: "作成する" }).click();
    const response = await created;
    expect(response.request().postDataJSON()).toMatchObject({ publishedAt: "now" });
    const item = (await response.json()) as Item;
    await expect(page).toHaveURL(new RegExp(`/admin/news/${item.id}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("お知らせを編集");
    await expect(page.getByTestId("news-saved-state").locator(".ui-badge")).toHaveText("✓ 公開中");
    await expect(page.locator(".adm-news-saved__when")).toHaveText(/^\d{4}\/\d{2}\/\d{2} \d{1,2}:\d{2}$/);
    const [row] = await sql<{ published_at: Date }[]>`SELECT published_at FROM news_items WHERE id = ${item.id}`;
    expect(row!.published_at.getTime()).toBeGreaterThanOrEqual(before - 5_000);
    expect(row!.published_at.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await userNewsIds(page)).toContain(item.id);
  });

  test("a future time schedules it in the admin's zone; it is not shown to users yet", async ({ page, context }) => {
    await signIn(context);
    const { tag, title } = tagged();
    tags.push(tag);
    await page.goto("/admin/news/new");
    await card(page, "日本語").getByLabel("タイトル", { exact: true }).fill(title("予約テスト"));
    await card(page, "日本語").getByLabel("本文", { exact: true }).fill("本文");
    await page.getByRole("radio", { name: "公開" }).click();
    const day = tokyoDate(new Date(Date.now() + 2 * DAY_MS));
    await page.getByLabel("公開日", { exact: true }).fill(day);
    await page.getByLabel("公開時刻", { exact: true }).fill("09:00");
    const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/admin/news") && r.request().method() === "POST");
    await page.getByRole("button", { name: "作成する" }).click();
    const item = (await (await created).json()) as Item;
    // 09:00 in Tokyo is 00:00 UTC, whatever the browser's zone.
    expect(item.publishedAt).toBe(`${day}T00:00:00.000Z`);
    await expect(page.getByTestId("news-saved-state").locator(".ui-badge")).toHaveText("予約");
    await expect(page.locator(".adm-news-saved__when")).toHaveText(`${day.replaceAll("-", "/")} 9:00`);
    expect(await userNewsIds(page)).not.toContain(item.id);
  });

  for (const locale of ["ja", "en"] as const) {
    test(`${locale}: a changed time earlier than now is the field's error, focus moves to it, nothing is sent and save stays enabled`, async ({ page, context }) => {
      await signIn(context);
      if (locale === "en") await useEnglish(page);
      const { tag, title } = tagged();
      tags.push(tag);
      let posts = 0;
      page.on("request", (request) => {
        if (request.url().endsWith("/api/v1/admin/news") && request.method() === "POST") posts += 1;
      });
      await page.goto("/admin/news/new");
      const ja = card(page, "日本語");
      await ja.getByLabel(locale === "ja" ? "タイトル" : "Title", { exact: true }).fill(title("過去"));
      await ja.getByLabel(locale === "ja" ? "本文" : "Body", { exact: true }).fill("本文");
      await page.getByRole("radio", { name: locale === "ja" ? "公開" : "Publish" }).click();
      const date = page.getByLabel(locale === "ja" ? "公開日" : "Publish date", { exact: true });
      await date.fill(tokyoDate(new Date(Date.now() - DAY_MS)));
      await page.getByLabel(locale === "ja" ? "公開時刻" : "Publish time", { exact: true }).fill("09:00");
      const save = page.getByRole("button", { name: locale === "ja" ? "作成する" : "Create" });
      await save.click();
      const error = page.getByText(locale === "ja" ? "現在より後の日時を指定してください" : "Choose a time after now");
      await expect(error).toBeVisible();
      await expect(date).toHaveAttribute("aria-invalid", "true");
      await expect(date).toBeFocused();
      await expect(save).toBeEnabled();
      expect(posts).toBe(0);
      // Fixed in place: the next save goes through.
      await date.fill(tokyoDate(new Date(Date.now() + 2 * DAY_MS)));
      await save.click();
      await expect(page).toHaveURL(/\/admin\/news\/[0-9a-f-]{36}$/);
    });
  }

  test("an English title without a body is the body's error, and focus moves to it", async ({ page, context }) => {
    await signIn(context);
    let posts = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/v1/admin/news") && request.method() === "POST") posts += 1;
    });
    await page.goto("/admin/news/new");
    await card(page, "日本語").getByLabel("タイトル", { exact: true }).fill("英語");
    await card(page, "日本語").getByLabel("本文", { exact: true }).fill("本文");
    const en = card(page, "English");
    await en.getByLabel("タイトル(任意)").fill("Title only");
    await page.getByRole("button", { name: "作成する" }).click();
    const body = en.getByLabel("本文(任意)");
    await expect(en.getByText("タイトルと本文の両方を入力してください")).toBeVisible();
    await expect(body).toHaveAttribute("aria-invalid", "true");
    await expect(en.getByLabel("タイトル(任意)")).not.toHaveAttribute("aria-invalid");
    await expect(body).toBeFocused();
    expect(posts).toBe(0);
  });

  test("a published item keeps its publish time when edited (no new unread), and 下書き takes it off /news", async ({ page, context }) => {
    await signIn(context);
    const { tag, title } = tagged();
    tags.push(tag);
    const item = await createNews(page, { titleJa: title("取り下げ"), publishedAt: "now" });
    expect(await userNewsIds(page)).toContain(item.id);
    const [stored] = await sql<{ published_at: Date }[]>`SELECT published_at FROM news_items WHERE id = ${item.id}`;

    await page.goto(`/admin/news/${item.id}`);
    const titleField = card(page, "日本語").getByLabel("タイトル", { exact: true });
    await expect(titleField).toHaveValue(title("取り下げ"));
    await expect(page.getByLabel("公開日", { exact: true })).toHaveValue(tokyoDate(new Date(item.publishedAt!)));
    // A wording fix: the time on screen (now in the past) is unchanged, so it saves and stays exactly as stored.
    await titleField.fill(title("取り下げ改"));
    await page.getByRole("button", { name: "保存" }).click();
    await expect(page.locator(".ui-submit-status")).toHaveAttribute("data-state", "saved");
    const [edited] = await sql<{ published_at: Date; title_ja: string }[]>`SELECT published_at, title_ja FROM news_items WHERE id = ${item.id}`;
    expect(edited!.title_ja).toBe(title("取り下げ改"));
    expect(edited!.published_at.toISOString()).toBe(stored!.published_at.toISOString());

    await page.getByRole("radio", { name: "下書き" }).click();
    await expect(page.getByTestId("news-when")).toHaveCount(0);
    await page.getByRole("button", { name: "保存" }).click();
    await expect(page.getByTestId("news-saved-state")).toHaveText("下書き");
    expect(await userNewsIds(page)).not.toContain(item.id);
    const [draft] = await sql<{ published_at: Date | null }[]>`SELECT published_at FROM news_items WHERE id = ${item.id}`;
    expect(draft!.published_at).toBeNull();
    await page.getByRole("link", { name: "お知らせ一覧へ戻る" }).click();
    await expect(page.locator(`[data-news-id="${item.id}"] .ui-badge`)).toHaveText("下書き");
  });
});

test.describe("deleting news", () => {
  for (const [locale, width] of [["ja", 390], ["en", 1280]] as const) {
    test(`${locale} at ${width}px: asks with the danger confirm, then removes it`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(context);
      if (locale === "en") await useEnglish(page);
      const { tag, title } = tagged();
      tags.push(tag);
      const item = await createNews(page, { titleJa: title("削除"), publishedAt: "now" });
      await page.goto(`/admin/news/${item.id}`);
      const words = locale === "ja"
        ? { card: "削除", action: "このお知らせを削除", title: "このお知らせを削除しますか", body: `「${title("削除")}」を削除します(元に戻せません)。`, confirm: "削除する", cancel: "キャンセル" }
        : { card: "Delete", action: "Delete this news", title: "Delete this news?", body: `Deletes “${title("削除")}” (this can't be undone).`, confirm: "Delete", cancel: "Cancel" };
      // The last card of the page.
      await expect(page.locator("#main .ui-card").last()).toHaveAccessibleName(words.card);
      const action = page.getByRole("button", { name: words.action });
      await expect(action).toHaveClass(/ui-button--danger/);
      await action.click();
      const dialog = page.getByRole("dialog", { name: words.title });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(words.body, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: words.confirm, exact: true })).toHaveClass(/ui-button--danger/);
      // Cancel sends nothing.
      await dialog.getByRole("button", { name: words.cancel }).click();
      await expect(page.locator("dialog")).toHaveCount(0);
      expect((await sql`SELECT 1 FROM news_items WHERE id = ${item.id}`).length).toBe(1);

      await action.click();
      const deleted = page.waitForResponse((r) => r.url().endsWith(`/api/v1/admin/news/${item.id}`) && r.request().method() === "DELETE");
      await page.getByRole("dialog", { name: words.title }).getByRole("button", { name: words.confirm, exact: true }).click();
      expect((await deleted).request().postDataJSON()).toEqual({ version: item.version });
      await expect(page).toHaveURL(/\/admin\/news$/);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("#main .ui-card")).toBeVisible();
      await expect(page.locator("#main .ui-card").locator(`[data-news-id="${item.id}"]`)).toHaveCount(0);
      expect((await sql`SELECT 1 FROM news_items WHERE id = ${item.id}`).length).toBe(0);
      expect(await userNewsIds(page)).not.toContain(item.id);
    });
  }

  test("an unknown id is not found, with the way back to the list", async ({ page, context }) => {
    await signIn(context);
    await page.goto(`/admin/news/${randomUUID()}`);
    await expect(page.getByRole("heading", { name: "お知らせが見つかりません" })).toBeVisible();
    await expect(page.locator("#main").getByRole("link", { name: "お知らせ一覧へ戻る" }).first()).toBeVisible();
  });
});

test.describe("a change made elsewhere (spec 13)", () => {
  /** The item changed by another tab after this page read it. */
  async function changeElsewhere(page: Page, item: Item, titleJa: string) {
    const res = await page.request.patch(`/api/v1/admin/news/${item.id}`, { headers: headers(), data: { version: item.version, titleJa } });
    expect(res.ok()).toBe(true);
  }

  test("saving over it, even after a re-read while typing, offers the latest or mine; mine overwrites", async ({ page, context }) => {
    await signIn(context);
    const { tag, title } = tagged();
    tags.push(tag);
    const item = await createNews(page, { titleJa: title("元"), publishedAt: null });
    await page.goto(`/admin/news/${item.id}`);
    const titleField = card(page, "日本語").getByLabel("タイトル", { exact: true });
    await expect(titleField).toHaveValue(title("元"));
    await titleField.fill(title("私"));
    await changeElsewhere(page, item, title("他"));
    // The page re-reads the item (a reconnect) while the input is unsaved: the input stays, and the save
    // still carries the version it started from, so it is a conflict rather than a silent overwrite (UI-6).
    const reread = page.waitForResponse((r) => r.url().endsWith(`/api/v1/admin/news/${item.id}`) && r.request().method() === "GET");
    await context.setOffline(true);
    await context.setOffline(false);
    expect(((await (await reread).json()) as Item).titleJa).toBe(title("他"));
    await expect(titleField).toHaveValue(title("私"));
    await page.getByRole("button", { name: "保存" }).click();
    const conflict = page.locator(".ui-conflict");
    await expect(conflict).toBeVisible();
    await expect(conflict.locator("dd").first()).toHaveText(`${title("他")} · 下書き`);
    await expect(conflict.locator("dd").nth(1)).toHaveText(`${title("私")} · 下書き`);
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(page.locator(".ui-submit-status")).toHaveAttribute("data-state", "saved");
    const [row] = await sql<{ title_ja: string; version: number }[]>`SELECT title_ja, version FROM news_items WHERE id = ${item.id}`;
    expect(row).toEqual({ title_ja: title("私"), version: item.version + 2 });
  });

  test("taking the latest shows it in the form and drops mine", async ({ page, context }) => {
    await signIn(context);
    const { tag, title } = tagged();
    tags.push(tag);
    const item = await createNews(page, { titleJa: title("元"), publishedAt: null });
    await page.goto(`/admin/news/${item.id}`);
    const titleField = card(page, "日本語").getByLabel("タイトル", { exact: true });
    await expect(titleField).toHaveValue(title("元"));
    await changeElsewhere(page, item, title("他"));
    await titleField.fill(title("私"));
    await page.getByRole("button", { name: "保存" }).click();
    await page.locator(".ui-conflict").getByRole("button", { name: "最新の値を使う" }).click();
    await expect(titleField).toHaveValue(title("他"));
    await expect(page.locator(".ui-conflict")).toHaveCount(0);
    const [row] = await sql<{ title_ja: string }[]>`SELECT title_ja FROM news_items WHERE id = ${item.id}`;
    expect(row!.title_ja).toBe(title("他"));
  });

  test("a delete over it offers the latest (keep it) or mine (delete anyway)", async ({ page, context }) => {
    await signIn(context);
    const { tag, title } = tagged();
    tags.push(tag);
    const item = await createNews(page, { titleJa: title("元"), publishedAt: null });
    await page.goto(`/admin/news/${item.id}`);
    await expect(card(page, "日本語").getByLabel("タイトル", { exact: true })).toHaveValue(title("元"));
    await changeElsewhere(page, item, title("他"));
    await page.getByRole("button", { name: "このお知らせを削除" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "削除する", exact: true }).click();
    const conflict = card(page, "削除").locator(".ui-conflict");
    await expect(conflict).toBeVisible();
    await expect(conflict.locator("dd").first()).toHaveText(title("他"));
    expect((await sql`SELECT 1 FROM news_items WHERE id = ${item.id}`).length).toBe(1);
    await conflict.getByRole("button", { name: "自分の入力で上書き" }).click();
    await expect(page).toHaveURL(/\/admin\/news$/);
    expect((await sql`SELECT 1 FROM news_items WHERE id = ${item.id}`).length).toBe(0);
  });
});
