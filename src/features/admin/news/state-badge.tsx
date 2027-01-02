"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback } from "react";

import { Badge } from "@/ui";

import type { AdminNews, NewsState } from "./model";

/** A publish date-time of the console (2027/01/05 9:00, Jan 5, 2027, 9:00) in the admin's time zone. */
export function useNewsDateTime() {
  const format = useFormatter();
  return useCallback((iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" }), [format]);
}

/** 公開中 green, 予約 gold, 下書き outlined (DESIGN-9): the state in words, never by colour alone. */
const TONE = { published: "accent", scheduled: "archived", draft: "outline" } as const satisfies Record<NewsState, string>;

/** The item's state in words. */
export function NewsStateBadge({ item }: { item: Pick<AdminNews, "state"> }) {
  const t = useTranslations("admin.news");
  return (
    <Badge tone={TONE[item.state]} data-news-state={item.state}>
      {t(`state.${item.state}`)}
    </Badge>
  );
}

/**
 * The edit page's title row (DESIGN-9): the saved state and, once it has one, the publish time
 * (「予約 · 2027/01/05 9:00」). The time sits beside the badge in muted text, not inside it, so it
 * keeps its case (the shared badge sets its words in capitals in English).
 */
export function NewsSavedState({ item }: { item: Pick<AdminNews, "state" | "publishedAt"> }) {
  const dateTime = useNewsDateTime();
  return (
    <span className="adm-news-saved" data-testid="news-saved-state">
      <NewsStateBadge item={item} />
      {item.publishedAt === null ? null : <span className="adm-news-saved__when">· {dateTime(item.publishedAt)}</span>}
    </span>
  );
}
