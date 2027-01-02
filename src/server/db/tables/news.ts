import { sql } from "drizzle-orm";
import { check, index, pgTable, text } from "drizzle-orm/pg-core";

import { createdAt, id, timestamptz, updatedAt, version } from "./columns";
import { ownerId } from "./users";

/** Longest news title and body, per language, in characters (code points; DESIGN-9). */
export const NEWS_TITLE_MAX = 80;
export const NEWS_BODY_MAX = 4000;

/**
 * Service news (spec 3.3, 4.4; NEWS-1): written by the admin, read by every
 * user. Service content, not user data, so there is no owner and no author
 * (the admin is an address in the environment, not a user row).
 *
 * The Japanese title and body are required; the English pair is optional and
 * is both or neither (readers fall back to Japanese). `published_at` NULL is
 * a draft; a future value is scheduled and becomes visible at that time, a
 * query-time condition with no job behind it.
 */
export const newsItems = pgTable(
  "news_items",
  {
    id: id(),
    titleJa: text("title_ja").notNull(),
    bodyJa: text("body_ja").notNull(),
    titleEn: text("title_en"),
    bodyEn: text("body_en"),
    publishedAt: timestamptz("published_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    check("news_title_ja_length", sql`char_length(${t.titleJa}) BETWEEN 1 AND ${sql.raw(String(NEWS_TITLE_MAX))}`),
    check("news_body_ja_length", sql`char_length(${t.bodyJa}) BETWEEN 1 AND ${sql.raw(String(NEWS_BODY_MAX))}`),
    check("news_title_en_length", sql`${t.titleEn} IS NULL OR char_length(${t.titleEn}) BETWEEN 1 AND ${sql.raw(String(NEWS_TITLE_MAX))}`),
    check("news_body_en_length", sql`${t.bodyEn} IS NULL OR char_length(${t.bodyEn}) BETWEEN 1 AND ${sql.raw(String(NEWS_BODY_MAX))}`),
    // Both branches use IS [NOT] NULL only, so a NULL cannot make the CHECK pass.
    check(
      "news_items_en_pair",
      sql`(${t.titleEn} IS NULL AND ${t.bodyEn} IS NULL) OR (${t.titleEn} IS NOT NULL AND ${t.bodyEn} IS NOT NULL)`,
    ),
    index("news_items_published_idx").on(t.publishedAt),
  ],
);

/**
 * How far each user has read the news: one row per user, the newest publish
 * time the user has seen. No row yet means the registration time, so news
 * published before the account existed is listed but never unread (PO
 * 2027-01-02). Written only by `PUT /api/v1/news/seen`, never by a read.
 */
export const newsReadStates = pgTable("news_read_states", {
  ownerId: ownerId().primaryKey(),
  seenAt: timestamptz("seen_at").notNull(),
  updatedAt: updatedAt(),
});
