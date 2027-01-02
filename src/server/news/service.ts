import "server-only";

import { and, asc, count, desc, eq, gt, isNotNull, lte, sql } from "drizzle-orm";

import { newsItems, newsReadStates, profiles, users, type NewsItem } from "@/server/db/schema";
import { notFound, updateVersioned, validationFailed, versionConflict, type Transaction } from "@/server/http";
import { resolveLocale, type Locale } from "@/i18n/config";

import { englishPairErrors, type CreateNewsValues, type PublishChoice, type UpdateNewsValues } from "./schema";

/** `/news` shows at most this many published items, newest first (DESIGN-9). */
export const NEWS_LIST_LIMIT = 50;

/** The unread count stops here; the bell only needs "some" and the name says "99+" past 99. */
export const NEWS_UNREAD_CAP = 100;

/** The admin's list; the beta stays far below it. */
export const NEWS_ADMIN_LIST_LIMIT = 500;

export type NewsState = "draft" | "scheduled" | "published";

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

/** Published and due: a scheduled item appears at its time, with no job behind it. */
const visibleAt = (now: Date) => and(isNotNull(newsItems.publishedAt), lte(newsItems.publishedAt, now));

/**
 * Where the user's unread news starts: the stored read state, else the
 * registration time (news published before the account is listed but not
 * unread, PO 2027-01-02).
 */
const baselineOf = (ownerId: string) =>
  sql`coalesce((SELECT ${newsReadStates.seenAt} FROM ${newsReadStates} WHERE ${newsReadStates.ownerId} = ${ownerId}), (SELECT ${users.createdAt} FROM ${users} WHERE ${users.id} = ${ownerId}))`;

export function newsState(publishedAt: Date | null, now: Date): NewsState {
  if (publishedAt === null) return "draft";
  return publishedAt.getTime() > now.getTime() ? "scheduled" : "published";
}

/**
 * `GET /api/v1/news`: the published items in the user's language (`lang`
 * says which one each item is in, Japanese when it has no English), and
 * `seenAt`, the baseline the page marks 「新着」 against. Reads only.
 */
export async function listNews(tx: Transaction, ownerId: string, now: Date, fallbackLocale: Locale) {
  const [me] = await tx
    .select({ seenAt: sql`coalesce(${newsReadStates.seenAt}, ${users.createdAt})`.mapWith(users.createdAt), locale: profiles.locale })
    .from(users)
    .leftJoin(newsReadStates, eq(newsReadStates.ownerId, users.id))
    .leftJoin(profiles, eq(profiles.ownerId, users.id))
    .where(eq(users.id, ownerId));
  const locale = me?.locale ?? fallbackLocale;
  const rows = await tx
    .select()
    .from(newsItems)
    .where(visibleAt(now))
    .orderBy(desc(newsItems.publishedAt), desc(newsItems.id))
    .limit(NEWS_LIST_LIMIT);
  return {
    seenAt: iso((me?.seenAt as Date | undefined) ?? null),
    items: rows.map((row) => {
      const english = locale === "en" && row.titleEn !== null && row.bodyEn !== null;
      return {
        id: row.id,
        title: english ? row.titleEn! : row.titleJa,
        body: english ? row.bodyEn! : row.bodyJa,
        lang: english ? ("en" as const) : ("ja" as const),
        publishedAt: row.publishedAt!.toISOString(),
      };
    }),
  };
}

/** `GET /api/v1/news/status`: published items newer than the baseline, capped. One count; reads only. */
export async function unreadCount(tx: Transaction, ownerId: string, now: Date): Promise<number> {
  const capped = tx
    .select({ one: sql`1` })
    .from(newsItems)
    .where(and(visibleAt(now), gt(newsItems.publishedAt, baselineOf(ownerId))))
    .limit(NEWS_UNREAD_CAP)
    .as("capped");
  const [row] = await tx.select({ n: count() }).from(capped);
  return row?.n ?? 0;
}

/**
 * `PUT /api/v1/news/seen`: moves the read state forward to `through` (the
 * newest item the page showed, so one published meanwhile stays unread),
 * clamped to now, never back, and never before registration.
 */
export async function markSeen(tx: Transaction, ownerId: string, through: Date, now: Date): Promise<void> {
  const clamped = through.getTime() < now.getTime() ? through : now;
  await tx.execute(sql`
    INSERT INTO ${newsReadStates} (owner_id, seen_at, updated_at)
    SELECT ${users.id}, greatest(${users.createdAt}, ${clamped.toISOString()}::timestamptz), ${now.toISOString()}::timestamptz
    FROM ${users} WHERE ${users.id} = ${ownerId}
    ON CONFLICT (owner_id) DO UPDATE
      SET seen_at = greatest(${newsReadStates}.seen_at, excluded.seen_at), updated_at = excluded.updated_at
  `);
}

/** What the admin sees of an item. */
export function presentAdminNews(row: NewsItem, now: Date) {
  return {
    id: row.id,
    titleJa: row.titleJa,
    bodyJa: row.bodyJa,
    titleEn: row.titleEn,
    bodyEn: row.bodyEn,
    publishedAt: iso(row.publishedAt),
    state: newsState(row.publishedAt, now),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    version: row.version,
  };
}

/** Drafts (newest edit first), then scheduled (soonest first), then published (newest first). */
export async function listAdminNews(tx: Transaction, now: Date) {
  const stamp = now.toISOString();
  const rank = sql`CASE WHEN ${newsItems.publishedAt} IS NULL THEN 0 WHEN ${newsItems.publishedAt} > ${stamp}::timestamptz THEN 1 ELSE 2 END`;
  const rows = await tx
    .select()
    .from(newsItems)
    .orderBy(
      asc(rank),
      sql`CASE WHEN ${newsItems.publishedAt} IS NULL THEN ${newsItems.updatedAt} END DESC`,
      sql`CASE WHEN ${newsItems.publishedAt} > ${stamp}::timestamptz THEN ${newsItems.publishedAt} END ASC`,
      desc(newsItems.publishedAt),
      desc(newsItems.id),
    )
    .limit(NEWS_ADMIN_LIST_LIMIT);
  return rows.map((row) => presentAdminNews(row, now));
}

export async function getAdminNews(tx: Transaction, id: string, now: Date) {
  const [row] = await tx.select().from(newsItems).where(eq(newsItems.id, id));
  if (!row) throw notFound();
  return presentAdminNews(row, now);
}

const PAST_MESSAGE = "Must not be earlier than now.";

/**
 * The stored publish time for a choice; a time earlier than now is refused unless it is the stored one.
 * "now" on an item already published keeps its stored time, so it is not unread again and keeps its place.
 */
function resolvePublishedAt(choice: PublishChoice, now: Date, stored: Date | null = null): Date | null {
  if (choice === null) return null;
  if (choice === "now") return stored !== null && stored.getTime() <= now.getTime() ? stored : now;
  const at = new Date(choice);
  const unchanged = stored !== null && stored.getTime() === at.getTime();
  if (!unchanged && at.getTime() < now.getTime()) throw validationFailed({ publishedAt: PAST_MESSAGE });
  return at;
}

export async function createNews(tx: Transaction, values: CreateNewsValues, now: Date) {
  const [row] = await tx
    .insert(newsItems)
    .values({ ...values, publishedAt: resolvePublishedAt(values.publishedAt, now), createdAt: now, updatedAt: now })
    .returning();
  return presentAdminNews(row!, now);
}

/**
 * Edits an item at `version`. A stale version is 409 with the current item.
 * Editing never makes an item unread again: the read state compares publish
 * times only, and an unchanged publish time stays as it is.
 */
export async function updateNews(tx: Transaction, id: string, body: UpdateNewsValues, now: Date) {
  const { version, publishedAt, ...changes } = body;
  const [current] = await tx.select().from(newsItems).where(eq(newsItems.id, id)).for("update");
  if (!current) throw notFound();
  if (current.version !== version) throw versionConflict(presentAdminNews(current, now));

  const pair = englishPairErrors({
    titleEn: changes.titleEn === undefined ? current.titleEn : changes.titleEn,
    bodyEn: changes.bodyEn === undefined ? current.bodyEn : changes.bodyEn,
  });
  if (Object.keys(pair).length > 0) throw validationFailed(pair);

  const set = {
    ...changes,
    ...(publishedAt === undefined ? {} : { publishedAt: resolvePublishedAt(publishedAt, now, current.publishedAt) }),
    updatedAt: now,
    version: sql`${newsItems.version} + 1`,
  };
  const row = await updateVersioned({
    update: () =>
      tx
        .update(newsItems)
        .set(set)
        .where(and(eq(newsItems.id, id), eq(newsItems.version, version)))
        .returning()
        .then((rows) => rows[0]),
    load: () => tx.select().from(newsItems).where(eq(newsItems.id, id)).then((rows) => rows[0]),
    represent: (latest) => presentAdminNews(latest, now),
  });
  return presentAdminNews(row, now);
}

/** Deletes an item at `version` (published or not); a stale version is 409 with the current item, which stays. */
export async function deleteNews(tx: Transaction, id: string, version: number, now: Date): Promise<void> {
  await updateVersioned({
    update: () =>
      tx
        .delete(newsItems)
        .where(and(eq(newsItems.id, id), eq(newsItems.version, version)))
        .returning()
        .then((rows) => rows[0]),
    load: () => tx.select().from(newsItems).where(eq(newsItems.id, id)).then((rows) => rows[0]),
    represent: (latest) => presentAdminNews(latest, now),
  });
}

/** The locale named by the request's `steadum_locale` cookie, for a user without a profile. */
export function cookieLocale(request: Request): Locale {
  const match = /(?:^|;\s*)steadum_locale=([^;]*)/.exec(request.headers.get("cookie") ?? "");
  return resolveLocale(match?.[1]);
}
