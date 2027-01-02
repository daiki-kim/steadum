import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures";
import { waitForLayoutSettled } from "../support/layout";
import { signIn, signInAgain } from "../support/login";
import { tapSpacingViolations } from "../support/tap-targets";
import { backdate, bell, focusWindow, forgetSeen, inEra, insertMany, insertNews, newsTag, quietNews, removeNews, seenAt, setLocale } from "./support";

/**
 * /news, the bell and its dot (DESIGN-9 §3.1-3.2, NEWS-3), against the real
 * news API and database. News has no owner: every item in the database is
 * every user's, and other tests (and NEWS-2's publishing) add items at any
 * time. So a test checks only its own tagged items (./support.ts: made long
 * ago, unread for its own backdated user, removed after it), compares a count
 * on screen with the server's count read in the same attempt, and asserts
 * "nothing unread" only for a user whose seen mark is in the far future
 * (quietNews). The tests run one after another to keep the database small.
 */
test.describe.configure({ mode: "serial" });

let tag = "";
test.beforeEach(() => {
  tag = newsTag();
});
test.afterEach(async () => {
  await removeNews(tag);
});

const NAME = {
  ja: { none: "お知らせ", unread: (n: string) => `お知らせ(未読 ${n} 件)`, title: "お知らせ", new: "新着", empty: "お知らせはありません" },
  en: { none: "News", unread: (n: string) => `News, ${n} unread`, title: "News", new: "New", empty: "No news yet" },
} as const;

const dots = (page: Page) => page.locator(".ui-news-dot");

/** The unread count the server reports now (the names below say the same number). */
async function unreadNow(page: Page): Promise<number> {
  return ((await (await page.request.get("/api/v1/news/status")).json()) as { unread: number }).unread;
}

test("the dot is in the server's first paint exactly when something is unread, before any script runs", async ({ page, context, browser }) => {
  const reader = await signIn(context);
  await backdate(reader.userId);
  await insertNews([{ titleJa: `${tag} 一件`, publishedAt: inEra(3) }]);
  const html = await (await page.request.get("/today")).text();
  // Both places: the top bar's icon link and the sidebar row, named with the count in words.
  expect(html.match(/class="ui-news-dot"/g)?.length, "dots in the markup").toBe(2);
  expect(/aria-label="お知らせ\(未読 \d+ 件\)"/.test(html), "the count in the name").toBe(true);

  const other = await browser.newContext();
  const quiet = await signIn(other);
  await quietNews(quiet.userId);
  const otherPage = await other.newPage();
  const clean = await (await otherPage.request.get("/today")).text();
  expect(clean.includes('href="/news"'), "the bell in the markup").toBe(true);
  expect(clean.includes("ui-news-dot"), "a dot in the markup").toBe(false);
  expect(/aria-label="お知らせ\(未読/.test(clean), "a count in the name").toBe(false);
  // With scripts on, it stays so: no dot appears from the client's own read.
  await otherPage.goto("/today");
  await expect(otherPage.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(dots(otherPage)).toHaveCount(0);
  await other.close();
});

for (const locale of ["ja", "en"] as const) {
  test(`${locale}: the bell's name carries the count in words, 99+ past 99, in the top bar and the sidebar`, async ({ page, context }) => {
    const me = await signIn(context);
    await setLocale(page, locale);
    await backdate(me.userId);
    await insertMany(tag, 3);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const link = bell(page, width);
      // The count is everyone's news; an item published between the page and the count read retries the pair.
      await expect(async () => {
        await page.goto("/today");
        await expect(link).toBeVisible();
        const name = await link.getAttribute("aria-label");
        expect(name).toBe(NAME[locale].unread(String(await unreadNow(page))));
      }).toPass();
      await expect(link.locator(".ui-news-dot")).toBeVisible();
      await expect(link.locator(".ui-news-dot")).toHaveAttribute("aria-hidden", "true");
    }
    await insertMany(tag, 100);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/today");
      await expect(bell(page, width)).toHaveAccessibleName(NAME[locale].unread("99+"));
    }
    // Nothing unread: the plain word, no dot.
    await quietNews(me.userId);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/today");
      await expect(bell(page, width)).toHaveAccessibleName(NAME[locale].none);
      await expect(dots(page)).toHaveCount(0);
    }
  });
}

for (const locale of ["ja", "en"] as const) {
  for (const width of [390, 1280]) {
    test(`${locale} at ${width}px: /news marks 新着 on what arrived since the last visit, marks it read, and shows none on the next visit`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      const me = await signIn(context);
      await setLocale(page, locale);
      await backdate(me.userId);
      const [older, , newest] = await insertNews([
        { titleJa: `${tag} 既読のお知らせ`, titleEn: `${tag} Seen news`, publishedAt: inEra(2) },
        { titleJa: `${tag} メンテナンス`, publishedAt: inEra(4) },
        { titleJa: `${tag} 食品の検索`, titleEn: `${tag} Food search`, publishedAt: inEra(5) },
      ]);
      // The previous visit read up to the third month.
      await page.request.put("/api/v1/news/seen", { headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": crypto.randomUUID() }, data: { through: inEra(3) } });

      await page.goto("/today");
      await expect(bell(page, width).locator(".ui-news-dot")).toBeVisible();
      const marked = page.waitForRequest((request) => request.url().endsWith("/api/v1/news/seen") && request.method() === "PUT");
      await bell(page, width).click();
      await expect(page).toHaveURL(/\/news$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(NAME[locale].title);
      // The bell is the current page; no area is.
      await expect(bell(page, width)).toHaveAttribute("aria-current", "page");
      await expect(page.locator(width < 1024 ? ".ui-bottom-nav [aria-current]" : ".ui-sidebar nav [aria-current]")).toHaveCount(0);

      const article = (id: string) => page.locator(`article#news-${id}`);
      await expect(article(newest!)).toBeVisible();
      const english = locale === "en";
      await expect(article(newest!).getByRole("heading", { level: 2 })).toHaveText(english ? `${tag} Food search` : `${tag} 食品の検索`);
      // Japanese only: the English page shows it in Japanese, marked as such.
      const fallback = page.locator("article", { hasText: `${tag} メンテナンス` });
      if (english) await expect(fallback.getByRole("heading", { level: 2 })).toHaveAttribute("lang", "ja");
      else await expect(fallback.getByRole("heading", { level: 2 })).not.toHaveAttribute("lang");
      const isNew = async (locator: ReturnType<typeof article>) => (await locator.locator(".ui-badge").allTextContents()).includes(NAME[locale].new);
      expect([await isNew(article(newest!)), await isNew(fallback), await isNew(article(older!))]).toEqual([true, true, false]);
      // The meta line is as tall with 新着 as without, so titles line up whether or not it is there.
      const metaHeight = async (locator: ReturnType<typeof article>) => (await locator.locator(".news-article__meta").boundingBox())!.height;
      expect(await metaHeight(article(newest!))).toBeCloseTo(await metaHeight(article(older!)), 1);
      // The line between articles runs to the card's edges.
      const card = (await page.locator("#main .ui-card").boundingBox())!;
      const row = (await article(older!).boundingBox())!;
      // (inside the card's 1px border)
      expect([row.x - card.x, card.width - row.width]).toEqual([1, 2]);
      // Newest first.
      const titles = await page.locator("article h2").allTextContents();
      const mine = titles.filter((title) => title.startsWith(tag));
      expect(mine).toEqual(english ? [`${tag} Food search`, `${tag} メンテナンス`, `${tag} Seen news`] : [`${tag} 食品の検索`, `${tag} メンテナンス`, `${tag} 既読のお知らせ`]);

      // Marked read up to the newest item shown, after the list rendered; the dot goes, 新着 stays on this visit.
      const through = JSON.parse((await marked).postData()!) as { through: string };
      const shownNewest = await page.locator("article time").first().getAttribute("datetime");
      expect(through.through).toBe(shownNewest);
      await expect.poll(() => seenAt(me.userId)).toBe(new Date(shownNewest!).toISOString());
      await expect(dots(page)).toHaveCount(0);
      await expect(article(newest!).locator(".ui-badge")).toHaveText(NAME[locale].new);

      // The next visit (in-app navigation back, then a reload): no 新着 on what this visit marked.
      await page.locator(width < 1024 ? ".ui-bottom-nav" : ".ui-sidebar nav").getByRole("link").first().click();
      await expect(page).toHaveURL(/\/today$/);
      await bell(page, width).click();
      await expect(article(newest!)).toBeVisible();
      await expect(article(newest!).locator(".ui-badge")).toHaveCount(0);
      await expect(fallback.locator(".ui-badge")).toHaveCount(0);
      await page.reload();
      await expect(article(newest!)).toBeVisible();
      // This test's own items only: news published meanwhile by others is new here, rightly.
      await expect(page.locator("article", { hasText: tag }).locator(".ui-badge")).toHaveCount(0);
    });
  }
}

test("a GET of /news or its list marks nothing read; only the page's own write does", async ({ page, context }) => {
  const me = await signIn(context);
  await backdate(me.userId);
  await insertNews([{ titleJa: `${tag} 一件`, publishedAt: inEra(3) }]);
  expect((await page.request.get("/news")).status()).toBe(200);
  expect((await page.request.get("/api/v1/news")).status()).toBe(200);
  expect(await seenAt(me.userId)).toBeNull();
  expect(await unreadNow(page)).toBeGreaterThan(0);
});

test("opening /news in one browser clears the dot in another one of the same account at its next window focus", async ({ page, context, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const me = await signIn(context);
  await backdate(me.userId);
  await insertNews([{ titleJa: `${tag} 二台目`, publishedAt: inEra(6) }]);
  await page.goto("/today");
  await expect(bell(page, 390).locator(".ui-news-dot")).toBeVisible();

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await signInAgain(phone, me.userId);
  const other = await phone.newPage();
  await other.goto("/news");
  await expect(other.locator("article", { hasText: `${tag} 二台目` })).toBeVisible();
  await expect(dots(other)).toHaveCount(0);
  // The other browser's mark covers this test's item (news published since by others may still be unread).
  const mine = (await (await page.request.get("/api/v1/news")).json()) as { items: { id: string; title: string; publishedAt: string }[] };
  const item = mine.items.find((entry) => entry.title.startsWith(tag))!;
  await expect.poll(async () => ((await seenAt(me.userId)) ?? "") >= new Date(item.publishedAt).toISOString()).toBe(true);
  await phone.close();

  // Unchanged until this window is focused again (no polling), then re-read with no reload.
  await page.waitForTimeout(300);
  await expect(bell(page, 390).locator(".ui-news-dot")).toBeVisible();
  const before = await bell(page, 390).getAttribute("aria-label");
  expect(before).toMatch(/^お知らせ\(未読 \d+ 件\)$/);
  const reread = page.waitForResponse((response) => response.url().endsWith("/api/v1/news/status"));
  await focusWindow(page);
  const answer = (await (await reread).json()) as { unread: number };
  // The bell now says what the server said at focus: without this test's item, whatever else is unread.
  await expect(bell(page, 390)).toHaveAccessibleName(answer.unread === 0 ? "お知らせ" : NAME.ja.unread(answer.unread > 99 ? "99+" : String(answer.unread)));
  await expect(bell(page, 390).locator(".ui-news-dot")).toHaveCount(answer.unread === 0 ? 0 : 1);
});

test("the body is plain text: paragraphs, a list and https links render; markup shows as typed and makes no element", async ({ page, context }) => {
  const me = await signIn(context);
  await backdate(me.userId);
  const body = "日本食品標準成分表の食品を検索できます。\n詳しくは https://example.com/help を見てください。\n\n- 読み方で見つかります\n- 目安量に「約」を付けます\n\n<img src=x onerror=\"window.__xss=1\"> **太字** http://example.com";
  const [id] = await insertNews([{ titleJa: `${tag} <b>本文</b>`, bodyJa: body, publishedAt: inEra(7) }]);
  await page.goto("/news");
  const article = page.locator(`article#news-${id}`);
  await expect(article).toBeVisible();
  await expect(article.getByRole("heading", { level: 2 })).toHaveText(`${tag} <b>本文</b>`);
  const blocks = article.locator(".ui-text-blocks");
  await expect(blocks.locator("> p")).toHaveCount(2);
  await expect(blocks.locator("> p").first()).toHaveText("日本食品標準成分表の食品を検索できます。詳しくは https://example.com/help を見てください。");
  await expect(blocks.locator("> p").first().locator("br")).toHaveCount(1);
  await expect(blocks.locator("> ul > li")).toHaveText(["読み方で見つかります", "目安量に「約」を付けます"]);
  const links = blocks.getByRole("link");
  await expect(links).toHaveCount(1);
  await expect(links).toHaveAttribute("href", "https://example.com/help");
  await expect(links).toHaveAttribute("rel", "noreferrer");
  await expect(links).not.toHaveAttribute("target");
  await expect(article.locator("img, b, strong")).toHaveCount(0);
  // 8px between blocks, none before the first (the margin reset must not win over the spacing).
  const margins = await blocks.evaluate((root) => [...root.children].map((child) => getComputedStyle(child).marginTop));
  expect(margins).toEqual(["0px", "8px", "8px"]);
  const gap = await blocks.evaluate((root) => root.children[2]!.getBoundingClientRect().top - root.children[1]!.getBoundingClientRect().bottom);
  expect(gap).toBeCloseTo(8, 0);
  await expect(blocks.locator("> p").last()).toHaveText('<img src=x onerror="window.__xss=1"> **太字** http://example.com');
  expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
});

for (const locale of ["ja", "en"] as const) {
  test(`${locale}: with no news, the card holds only the empty heading`, async ({ page, context }) => {
    const me = await signIn(context);
    await setLocale(page, locale);
    await quietNews(me.userId);
    // Other tests' news is shared; the empty list is this response.
    await page.route("**/api/v1/news", (route) => route.fulfill({ json: { seenAt: null, items: [] } }));
    let writes = 0;
    await page.route("**/api/v1/news/seen", (route) => {
      writes += 1;
      return route.fulfill({ status: 204 });
    });
    await page.goto("/news");
    const empty = page.locator("#main .ui-card").getByRole("heading", { level: 2 });
    await expect(empty).toHaveText(NAME[locale].empty);
    await expect(empty).toBeVisible();
    await expect(page.locator("#main .ui-card")).toHaveCount(1);
    await expect(page.locator("#main article")).toHaveCount(0);
    expect(writes).toBe(0);
  });
}

test("a failed read of the list offers a retry, and a failed mark is silent", async ({ page, context }) => {
  const me = await signIn(context);
  await backdate(me.userId);
  await insertNews([{ titleJa: `${tag} 失敗`, publishedAt: inEra(8) }]);
  let fail = true;
  await page.route("**/api/v1/news", (route) => (fail ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "x" } } }) : route.fallback()));
  await page.route("**/api/v1/news/seen", (route) => route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "x" } } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/news");
  const retry = page.locator("#main").getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.click();
  await expect(page.locator("article", { hasText: `${tag} 失敗` })).toBeVisible();
  // The mark failed: no message anywhere, the dot stays, nothing stored.
  await page.waitForTimeout(300);
  await expect(page.locator("#main [role=alert]")).toHaveCount(0);
  await expect(bell(page, 390).locator(".ui-news-dot")).toBeVisible();
  expect(await seenAt(me.userId)).toBeNull();
});

const WIDTHS = [320, 344, 360, 390, 1024, 1280];

for (const locale of ["ja", "en"] as const) {
  test(`${locale}: the bell and the admin shield share the top bar's right end, and the sidebar foot holds both rows, from 320px to 1280px`, async ({ page, context }) => {
    const me = await signIn(context);
    await setLocale(page, locale);
    await backdate(me.userId);
    await insertNews([{ titleJa: `${tag} 配置`, publishedAt: inEra(9) }]);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      // /news last: opening it marks the news read, so the dot is gone after it.
      await forgetSeen(me.userId);
      for (const path of ["/today", "/admin/invites", "/news"]) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await waitForLayoutSettled(page);
        const where = `${width}px ${path}`;
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), where).toBe(true);
        // Today's continuity map keeps its own, smaller grid pitch (FIX-10): the chrome is what is checked here.
        expect(await tapSpacingViolations(page, { exclude: ".ui-grid__link" }), where).toEqual([]);
        const link = bell(page, width);
        const box = (await link.boundingBox())!;
        if (width < 1024) {
          const header = (await page.locator(".ui-mobile-header").boundingBox())!;
          const shield = (await page.locator(".ui-mobile-header__end a[href='/admin']").boundingBox())!;
          const brand = (await page.locator(".ui-mobile-header .ui-brand").boundingBox())!;
          expect([box.width, box.height], where).toEqual([44, 44]);
          // The bell at the right end, 8px in; the shield touching it on the left; the lockup whole before both.
          expect(header.x + header.width - (box.x + box.width), where).toBeCloseTo(8, 0);
          expect([shield.width, shield.height], where).toEqual([44, 44]);
          expect(shield.x + shield.width, where).toBeCloseTo(box.x, 0);
          expect(shield.y, where).toBeCloseTo(box.y, 0);
          expect(brand.x + brand.width, where).toBeLessThanOrEqual(shield.x);
          // The current bar lands under whichever icon is current, on the bar's bottom edge.
          const current = path === "/news" ? link : path.startsWith("/admin") ? page.locator(".ui-mobile-header__end a[href='/admin']") : null;
          for (const icon of [link, page.locator(".ui-mobile-header__end a[href='/admin']")]) {
            const bar = await icon.evaluate((el) => {
              const after = getComputedStyle(el, "::after");
              const rect = el.getBoundingClientRect();
              return { content: after.content, bottom: rect.bottom - parseFloat(after.bottom), left: rect.left + parseFloat(after.left) };
            });
            const iconBox = (await icon.boundingBox())!;
            if (current !== null && (await icon.getAttribute("href")) === (await current.getAttribute("href"))) {
              expect(bar.content, where).not.toBe("none");
              expect(bar.bottom, where).toBeCloseTo(header.y + header.height - 1, 0);
              expect(bar.left + 10, where).toBeCloseTo(iconBox.x + iconBox.width / 2, 0);
            } else {
              expect(bar.content, where).toBe("none");
            }
          }
          if (path !== "/news") {
            // The dot over the bell's top right: 8px, a 2px ring, centred at (30, 13) of the 44px box.
            const dot = (await link.locator(".ui-news-dot").boundingBox())!;
            expect([dot.width, dot.height], where).toEqual([12, 12]);
            expect(dot.x + 6 - box.x, where).toBeCloseTo(30, 0);
            expect(dot.y + 6 - box.y, where).toBeCloseTo(13, 0);
          }
        } else {
          const rows = page.locator(".ui-sidebar__foot a");
          await expect(rows).toHaveCount(2);
          expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute("href"))), where).toEqual(["/news", "/admin"]);
          expect(box.height, where).toBeGreaterThanOrEqual(44);
          if (path === "/news") {
            // Current: the fill and the bar, the label in body text (not an area accent).
            const [color, text] = await link.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(document.body).color]);
            expect(color, where).toBe(text);
          } else {
            // The dot after the label, 8px apart, centred on it.
            const label = (await link.locator(".ui-news-label > span").first().boundingBox())!;
            const dot = (await link.locator(".ui-news-dot").boundingBox())!;
            expect([dot.width, dot.height], where).toEqual([8, 8]);
            expect(dot.x - (label.x + label.width), where).toBeCloseTo(8, 0);
            expect(dot.y + 4, where).toBeCloseTo(label.y + label.height / 2, 0);
          }
        }
      }
    }
  });
}

test("the bell shows a focus outline when reached with Tab, in the top bar and the sidebar foot", async ({ page, context }) => {
  await signIn(context);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const link = bell(page, width);
    let reached = false;
    for (let i = 0; i < 40 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await link.evaluate((el) => el === document.activeElement);
    }
    expect(reached, `${width}px`).toBe(true);
    const outline = await link.evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`);
    expect(outline).not.toMatch(/^none|\b0px$/);
  }
});
