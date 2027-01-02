import type { Page } from "@playwright/test";

/** Fixed admin lists (INV-3) for layout checks and visual snapshots: every invite state, and an address long enough to wrap. */
export const LONG = "a.very.long.address.of.someone.invited-to-steadum@example-mail-provider.invalid";
const DAY = "2026-06-15T10:00:00.000Z";
const LATER = "2026-06-22T10:00:00.000Z";
export const invite = (id: number, email: string | null, status: string) => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  email,
  status,
  createdAt: DAY,
  expiresAt: LATER,
  usedAt: status === "used" ? DAY : null,
  revokedAt: status === "revoked" ? DAY : null,
  version: 1,
});

/** Fixed news (NEWS-2): a draft, a scheduled and a published item, the longest title (80 characters) among them. */
export const LONG_TITLE = "年末年始の運用とメンテナンスのお知らせ(ベータ版の全機能が対象です)".padEnd(80, "あ");
export const NEWS_ID = "00000000-0000-4000-8000-0000000000a2";
export const newsItem = (id: string, titleJa: string, publishedAt: string | null, state: string) => ({
  id,
  titleJa,
  bodyJa: "日本食品標準成分表の約 2,500 食品を検索できるようになりました。\n\n- 読み方や別名でも見つかります\n- 目安量には「約」を付けて表示します",
  titleEn: "Food search covers more foods",
  bodyEn: "You can now search about 2,500 foods from the Standard Tables.\n\n- Readings and other names find them too",
  publishedAt,
  state,
  createdAt: DAY,
  updatedAt: DAY,
  version: 3,
});

export async function fixNews(page: Page) {
  const items = [
    newsItem("00000000-0000-4000-8000-0000000000a1", LONG_TITLE, null, "draft"),
    newsItem(NEWS_ID, "食品の検索が広がりました", "2099-01-05T00:00:00.000Z", "scheduled"),
    newsItem("00000000-0000-4000-8000-0000000000a3", "1月8日 2:00〜2:30 にメンテナンスを行います", LATER, "published"),
    newsItem("00000000-0000-4000-8000-0000000000a4", "ベータ版を公開しました", DAY, "published"),
  ];
  await page.route("**/api/v1/admin/news", (route) => (route.request().method() === "GET" ? route.fulfill({ json: { items } }) : route.fallback()));
  await page.route("**/api/v1/admin/news/*", (route) => {
    const item = items.find((entry) => route.request().url().endsWith(entry.id));
    return route.request().method() === "GET" && item ? route.fulfill({ json: item }) : route.fallback();
  });
}

export async function fixLists(page: Page) {
  await page.route("**/api/v1/admin/invites", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { invites: [invite(1, LONG, "active"), invite(2, null, "active"), invite(3, "used@example.invalid", "used"), invite(4, null, "expired"), invite(5, "x@example.invalid", "revoked")] } })
      : route.fallback(),
  );
  await page.route("**/api/v1/admin/allowlist", (route) => route.fulfill({ json: { accounts: [{ email: LONG, createdAt: DAY }, { email: "owner@steadum.invalid", createdAt: DAY }] } }));
}

