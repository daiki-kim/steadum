import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";
import postgres from "postgres";

/**
 * News fixtures (NEWS-3). News items are service content, shared by every
 * user of the run, so a test must never make news unread for anyone else:
 * its items are published long ago (in {@link ERA}) and only its own user,
 * registered before them ({@link backdate}), counts them as unread; a user
 * registered now lists them but never counts them (PO 2027-01-02). Each
 * test deletes its own items by their tag.
 */
export const ERA = 2001;

let sql: postgres.Sql | undefined;
export function db(): postgres.Sql {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set; global-setup did not run");
  sql ??= postgres(url, { max: 2, onnotice: () => undefined });
  return sql;
}

/** An instant in the fixture era: `month` 1-12, `day` 1-28. */
export const inEra = (month: number, day = 1) => new Date(Date.UTC(ERA, month - 1, day, 0, 0, 0)).toISOString();

/** Registers `userId` at the start of the era, so the era's items are unread for it (and only for it). */
export async function backdate(userId: string): Promise<void> {
  await db()`UPDATE users SET created_at = ${`${ERA}-01-01T00:00:00Z`} WHERE id = ${userId}`;
}

/**
 * Marks `userId` read far into the future, so no item, this run's or another
 * test's, is ever unread for it (the read state only moves forward): the
 * visual snapshots draw no dot.
 */
export async function quietNews(userId: string): Promise<void> {
  await db()`
    INSERT INTO news_read_states (owner_id, seen_at) VALUES (${userId}, '2999-01-01T00:00:00Z')
    ON CONFLICT (owner_id) DO UPDATE SET seen_at = excluded.seen_at`;
}

/** Forgets what `userId` has read (no row: unread starts at registration again). */
export async function forgetSeen(userId: string): Promise<void> {
  await db()`DELETE FROM news_read_states WHERE owner_id = ${userId}`;
}

/** The read state stored for `userId`, or null. */
export async function seenAt(userId: string): Promise<string | null> {
  const [row] = await db()<{ seen_at: Date }[]>`SELECT seen_at FROM news_read_states WHERE owner_id = ${userId}`;
  return row ? row.seen_at.toISOString() : null;
}

export type NewsSeed = { titleJa: string; bodyJa?: string; titleEn?: string; bodyEn?: string; publishedAt: string };

/** A tag for one test's items; their titles start with it so `removeNews` takes them away. */
export const newsTag = () => `[e2e ${randomUUID().slice(0, 8)}]`;

export async function insertNews(items: NewsSeed[]): Promise<string[]> {
  const ids: string[] = [];
  for (const item of items) {
    const [row] = await db()<{ id: string }[]>`
      INSERT INTO news_items (title_ja, body_ja, title_en, body_en, published_at)
      VALUES (${item.titleJa}, ${item.bodyJa ?? "本文"}, ${item.titleEn ?? null}, ${item.titleEn ? (item.bodyEn ?? "Body") : null}, ${item.publishedAt})
      RETURNING id`;
    ids.push(row!.id);
  }
  return ids;
}

/** `count` items of one tag, one minute apart from the era's second month on. */
export async function insertMany(tag: string, count: number): Promise<void> {
  await db()`
    INSERT INTO news_items (title_ja, body_ja, published_at)
    SELECT ${tag} || ' ' || n, '本文', ${inEra(2)}::timestamptz + n * interval '1 minute' FROM generate_series(1, ${count}) AS n`;
}

export async function removeNews(tag: string): Promise<void> {
  await db()`DELETE FROM news_items WHERE starts_with(title_ja, ${tag})`;
}

export async function setLocale(page: Page, locale: "ja" | "en"): Promise<void> {
  if (locale === "ja") return;
  const response = await page.request.patch("/api/v1/profile", {
    headers: { origin: process.env.E2E_BASE_URL!, "Idempotency-Key": randomUUID() },
    data: { version: 1, locale },
  });
  if (!response.ok()) throw new Error(`profile: ${response.status()}`);
}

/** The bell the viewport shows: the top bar's icon link below 1024px, the sidebar foot's row from 1024px. */
export const bell = (page: Page, width: number) =>
  page.locator(width < 1024 ? ".ui-mobile-header__end a[href='/news']" : ".ui-sidebar__foot a[href='/news']");

/**
 * The user coming back to this window: it is brought to the front (visible again, as after using another
 * browser) and the page hears the visibilitychange TanStack Query listens for.
 */
export async function focusWindow(page: Page): Promise<void> {
  await page.bringToFront();
  // The browser's own event bubbles from the document to the window, where the listener is.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
}
