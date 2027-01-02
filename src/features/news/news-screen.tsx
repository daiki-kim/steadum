"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { Badge, Card, EmptyState, Page, ResourceView, TextBlocks } from "@/ui";
import { NEWS_STATUS_KEY, type NewsStatus } from "@/ui/shell/news-status";

import { fetchNewsList, isNewSince, markNewsSeen, NEWS_LIST_KEY, type NewsList } from "./queries";

import "./news.css";

/**
 * `/news` (spec 3.3, DESIGN-9 §3.2): the published news, newest first, as
 * articles in one card. Items published after the read state the page arrived
 * with carry 「新着」 until the page is left. After the list has rendered (never
 * on the GET), the page marks everything it showed read, up to the newest
 * item's publish time (so one published meanwhile stays unread), and the bell's
 * count goes to 0. A failed mark is silent: the dot stays and the next visit
 * tries again. The next visit shows no 「新着」 on what this one marked.
 */
export function NewsScreen() {
  const t = useTranslations("news");
  const list = useQuery({ queryKey: NEWS_LIST_KEY, queryFn: fetchNewsList });
  const queryClient = useQueryClient();
  // The read state the page arrived with, kept for this visit: marking read moves the stored one on.
  const [baseline, setBaseline] = useState<{ seenAt: string | null } | null>(null);
  if (baseline === null && list.data) setBaseline({ seenAt: list.data.seenAt });
  const newest = list.data?.items[0]?.publishedAt ?? null;
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (newest === null || marked.current === newest) return;
    marked.current = newest;
    markNewsSeen(newest).then(
      async () => {
        // A count read started before the mark (a focus or navigation re-read) must not land afterwards and bring the dot back.
        await queryClient.cancelQueries({ queryKey: NEWS_STATUS_KEY });
        queryClient.setQueryData<NewsList>(NEWS_LIST_KEY, (data) =>
          data && (data.seenAt === null || Date.parse(data.seenAt) < Date.parse(newest)) ? { ...data, seenAt: newest } : data,
        );
        queryClient.setQueryData<NewsStatus>(NEWS_STATUS_KEY, { unread: 0 });
      },
      () => {
        // Silent (DESIGN-9): the next visit tries again.
        marked.current = null;
      },
    );
  }, [newest, queryClient]);
  return (
    <Page title={t("title")} layout="form">
      <ResourceView query={list}>
        {(data) => (
          <Card>
            {data.items.length === 0 ? (
              <EmptyState title={t("empty")} />
            ) : (
              data.items.map((item) => <NewsArticle key={item.id} item={item} isNew={isNewSince(item, baseline?.seenAt ?? data.seenAt)} />)
            )}
          </Card>
        )}
      </ResourceView>
    </Page>
  );
}

function NewsArticle({ item, isNew }: { item: NewsList["items"][number]; isNew: boolean }) {
  const t = useTranslations("news");
  const format = useFormatter();
  const locale = useLocale();
  // A Japanese fallback on an English page says so to assistive technology and the hyphenation.
  const lang = item.lang === locale ? undefined : item.lang;
  return (
    <article className="news-article" id={`news-${item.id}`}>
      <p className="news-article__meta">
        <time dateTime={item.publishedAt}>{format.dateTime(new Date(item.publishedAt), { dateStyle: "medium" })}</time>
        {isNew ? <Badge tone="accent">{t("new")}</Badge> : null}
      </p>
      <h2 className="news-article__title" lang={lang}>
        {item.title}
      </h2>
      <TextBlocks text={item.body} lang={lang} />
    </article>
  );
}
