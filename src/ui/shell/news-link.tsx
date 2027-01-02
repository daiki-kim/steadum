"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { Icon } from "../icons";
import { useNewsUnread } from "./news-status";

export const NEWS_HREF = "/news";

/** The count as the name says it: exact up to 99, then 99+ (the server stops counting at 100). */
export const unreadLabel = (count: number) => (count > 99 ? "99+" : String(count));

/**
 * The news bell (DESIGN-9 §3.1): an icon link at the right end of the mobile
 * top bar (`place="bar"`) or the first row of the sidebar foot
 * (`place="sidebar"`). While news is unread, an 8px dot in the primary green
 * (aria-hidden: the name says it in words, 「お知らせ(未読 3 件)」); current
 * (`aria-current="page"`) on `/news`. The dot never animates.
 */
export function NewsLink({ place, seed }: { place: "bar" | "sidebar"; seed: number | null }) {
  const t = useTranslations("news");
  const pathname = (usePathname() ?? "").replace(/\/+$/, "");
  const unread = useNewsUnread(seed);
  const name = unread > 0 ? t("unread", { count: unreadLabel(unread) }) : t("title");
  const current = pathname === NEWS_HREF ? "page" : undefined;
  const dot = unread > 0 ? <span className="ui-news-dot" aria-hidden="true" data-testid="news-dot" /> : null;
  if (place === "bar") {
    return (
      <Link href={NEWS_HREF} className="ui-chrome-nav__link" aria-label={name} aria-current={current}>
        <Icon name="bell" className="ui-nav__icon" />
        {dot}
      </Link>
    );
  }
  return (
    <Link href={NEWS_HREF} className="ui-nav__link ui-nav__link--quiet" aria-label={unread > 0 ? name : undefined} aria-current={current}>
      <Icon name="bell" className="ui-nav__icon" />
      <span className="ui-news-label">
        <span>{t("title")}</span>
        {dot}
      </span>
    </Link>
  );
}
