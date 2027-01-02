"use client";

import { useTranslations } from "next-intl";

import { Card, EmptyState, List, ListRow, Page, ResourceView } from "@/ui";

import { useAdminDate } from "./format";
import { useAllowlist } from "./queries";

/**
 * `/admin/allowlist` (spec 4.4, DESIGN-9): each account's address and registration date and
 * nothing else. Only the admin reaches it (src/app/admin/layout.tsx).
 */
export function AllowlistScreen() {
  const t = useTranslations("admin.allowlist");
  const date = useAdminDate();
  const accounts = useAllowlist();
  return (
    <Page title={t("title")}>
      <Card>
        <ResourceView query={accounts} headingLevel={2}>
          {(list) =>
            list.length === 0 ? (
              <EmptyState headingLevel={2} title={t("emptyTitle")} />
            ) : (
              <List columns={2} aria-label={t("listLabel")}>
                {list.map((account) => (
                  <ListRow key={account.email} title={account.email} meta={t("registered", { date: date(account.createdAt) })} />
                ))}
              </List>
            )
          }
        </ResourceView>
      </Card>
    </Page>
  );
}
