"use client";

import { useTranslations } from "next-intl";

import { Card, EmptyState, FloatingAction, List, ListRow, Page, ResourceView } from "@/ui";

import { NEW_NEWS_HREF, newsHref } from "./model";
import { useAdminNewsList } from "./queries";
import { NewsStateBadge, useNewsDateTime } from "./state-badge";

/**
 * `/admin/news` (spec 4.4, DESIGN-9): every item, drafts first, then scheduled, then published,
 * each a row with its Japanese title, its publish time and its state in words. Only the admin
 * reaches it (src/app/admin/layout.tsx).
 */
export function NewsListScreen() {
  const t = useTranslations("admin.news");
  const dateTime = useNewsDateTime();
  const items = useAdminNewsList();
  return (
    <Page title={t("title")} primary={<FloatingAction href={NEW_NEWS_HREF}>{t("create")}</FloatingAction>}>
      <Card>
        <ResourceView query={items} headingLevel={2}>
          {(list) =>
            list.length === 0 ? (
              // No action: the create is the screen's primary, already on screen (FIX-27).
              <EmptyState headingLevel={2} title={t("emptyTitle")} />
            ) : (
              <List aria-label={t("listLabel")}>
                {list.map((item) => (
                  <ListRow
                    key={item.id}
                    data-news-id={item.id}
                    href={newsHref(item.id)}
                    chevron
                    title={item.titleJa}
                    meta={item.publishedAt === null ? undefined : dateTime(item.publishedAt)}
                    badges={<NewsStateBadge item={item} />}
                  />
                ))}
              </List>
            )
          }
        </ResourceView>
      </Card>
    </Page>
  );
}
