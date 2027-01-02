import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { focusWindow } from "../news/support";
import { waitForLayoutSettled } from "../support/layout";
import { NOW, type Locale } from "./seed";
import { signIn } from "./sign-in";

/**
 * Visual snapshots of /news and the bell's dot (NEWS-3, DESIGN-9 §3.1-3.2) at
 * 390px and 1280px, ja and en: the page with items new on arrival (新着) and
 * with none, the empty page, and Settings with the dot on the bell. The list
 * and the count are fixed responses (news is shared by every test of the run),
 * and the user's read state is far in the future (./sign-in.ts), so only these
 * responses decide what is drawn. Baselines are made on macOS (B-062).
 */
test.skip(process.platform !== "darwin", "visual baselines are made and compared on macOS only (decisions B-062)");

const WIDTHS = [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 800 },
] as const;
const LOCALES: Locale[] = ["ja", "en"];

const at = (date: string, time: string) => new Date(`${date}T${time}:00+09:00`).toISOString();

const ITEMS = {
  ja: [
    {
      id: "00000000-0000-4000-8000-000000000301",
      title: "食品の検索が広がりました",
      body: "日本食品標準成分表の約 2,500 食品を検索できるようになりました。\n\n- 読み方や別名でも見つかります\n- 目安量には「約」を付けて表示します",
      lang: "ja",
      publishedAt: at("2026-06-14", "10:00"),
    },
    { id: "00000000-0000-4000-8000-000000000302", title: "6月20日 2:00〜2:30 にメンテナンスを行います", body: "この間は記録を保存できません。詳しくは https://example.com/status をご覧ください。", lang: "ja", publishedAt: at("2026-06-12", "18:00") },
    { id: "00000000-0000-4000-8000-000000000303", title: "ベータ版を公開しました", body: "ベータ版の間は無料で使えます。", lang: "ja", publishedAt: at("2026-06-01", "09:00") },
  ],
  en: [
    {
      id: "00000000-0000-4000-8000-000000000301",
      title: "Food search covers more",
      body: "About 2,500 foods of the Standard Tables of Food Composition in Japan can now be found.\n\n- Foods are found by reading and other names\n- Natural portions are shown with “about”",
      lang: "en",
      publishedAt: at("2026-06-14", "10:00"),
    },
    // No English text: shown in Japanese.
    { id: "00000000-0000-4000-8000-000000000302", title: "6月20日 2:00〜2:30 にメンテナンスを行います", body: "この間は記録を保存できません。詳しくは https://example.com/status をご覧ください。", lang: "ja", publishedAt: at("2026-06-12", "18:00") },
    { id: "00000000-0000-4000-8000-000000000303", title: "The beta is open", body: "Steadum is free during the beta.", lang: "en", publishedAt: at("2026-06-01", "09:00") },
  ],
} as const;

/** The list and the mark as fixed responses; the mark is answered without touching the database. */
async function fixNews(page: Page, locale: Locale, seenAt: string | null) {
  await page.route("**/api/v1/news", (route) => route.fulfill({ json: { seenAt, items: seenAt === "empty" ? [] : ITEMS[locale] } }));
  await page.route("**/api/v1/news/seen", (route) => route.fulfill({ status: 204 }));
}

async function setLocale(page: Page, locale: Locale) {
  if (locale === "ja") return;
  const res = await page.request.patch("/api/v1/profile", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { version: 1, locale } });
  expect(res.ok()).toBe(true);
}

/** The whole page in one image, the fixed bars at its bottom (as screens.spec.ts). */
async function snapshot(page: Page, name: string) {
  await waitForLayoutSettled(page);
  const width = page.viewportSize()!.width;
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height });
  await waitForLayoutSettled(page);
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot(name, { maxDiffPixels: 100, threshold: 0.01 });
}

for (const size of WIDTHS) {
  for (const locale of LOCALES) {
    test.describe(`${size.name} ${size.width}px ${locale}`, () => {
      test.use({ viewport: { width: size.width, height: size.height } });
      test.beforeEach(async ({ page, context }) => {
        await page.clock.setFixedTime(NOW);
        await signIn(context);
        await setLocale(page, locale);
      });

      test("news with new items", async ({ page }) => {
        // The last visit read up to the 10th: the two newer items are new on this visit.
        await fixNews(page, locale, at("2026-06-10", "00:00"));
        const marked = page.waitForRequest((request) => request.url().endsWith("/api/v1/news/seen"));
        await page.goto("/news");
        await expect(page.locator("#main article")).toHaveCount(3);
        await marked;
        await expect(page.locator("#main article .ui-badge")).toHaveCount(2);
        await expect(page.locator(".ui-news-dot")).toHaveCount(0);
        await snapshot(page, `news-unread-${size.name}-${locale}.png`);
      });

      test("news all read", async ({ page }) => {
        await fixNews(page, locale, ITEMS[locale][0].publishedAt);
        await page.goto("/news");
        await expect(page.locator("#main article")).toHaveCount(3);
        await expect(page.locator("#main article .ui-badge")).toHaveCount(0);
        await snapshot(page, `news-read-${size.name}-${locale}.png`);
      });

      test("news empty", async ({ page }) => {
        await fixNews(page, locale, "empty");
        await page.goto("/news");
        await expect(page.locator("#main .ui-empty__title")).toBeVisible();
        await snapshot(page, `news-empty-${size.name}-${locale}.png`);
      });

      test("settings with unread news", async ({ page }) => {
        // The count read again at a window focus (the user's own read state is far ahead, so the seed is 0).
        await page.route("**/api/v1/news/status", (route) => route.fulfill({ json: { unread: 2 } }));
        await page.goto("/settings");
        await expect(page.locator("#main .ui-list-row").first()).toBeVisible();
        await focusWindow(page);
        await expect(page.locator(".ui-news-dot").first()).toBeAttached();
        await snapshot(page, `news-bell-unread-${size.name}-${locale}.png`);
      });
    });
  }
}
