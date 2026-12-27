"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button, Card, EmptyState, FloatingAction, List, ListRow, Page, ResourceView } from "@/ui";

import { CreateInviteDialog } from "./create-invite-dialog";
import { useAdminDate } from "./format";
import { InviteList } from "./invite-list";
import { useAllowlist, useInvites } from "./queries";

import "./admin.css";

function AllowlistCard() {
  const t = useTranslations("admin.allowlist");
  const date = useAdminDate();
  const accounts = useAllowlist();
  return (
    <Card title={t("title")} region>
      <ResourceView query={accounts} headingLevel={3}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState headingLevel={3} title={t("emptyTitle")} />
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
  );
}

/**
 * `/admin` (spec 4.4, 12.1): the admin's invite links (create, copy right
 * after creating, revoke) and the allowlist, which shows each account's
 * address and registration date and nothing else. Only the admin reaches it
 * (src/app/admin/layout.tsx); Settings links here for the admin alone.
 */
export function AdminScreen() {
  const t = useTranslations("admin");
  const invites = useInvites();
  const [creating, setCreating] = useState(false);
  const [enteredId, setEnteredId] = useState<string | null>(null);
  const openCreate = () => setCreating(true);

  return (
    <Page
      back={{ href: "/settings", label: t("backToSettings") }}
      title={t("title")}
      primary={<FloatingAction onClick={openCreate}>{t("invites.create")}</FloatingAction>}
    >
      <div className="admin-cards">
        <Card title={t("invites.title")} region>
          <ResourceView query={invites} headingLevel={3}>
            {(list) =>
              list.length === 0 ? (
                <EmptyState
                  headingLevel={3}
                  title={t("invites.emptyTitle")}
                  action={
                    <Button variant="secondary" onClick={openCreate}>
                      {t("invites.create")}
                    </Button>
                  }
                />
              ) : (
                <InviteList invites={list} enteredId={enteredId} />
              )
            }
          </ResourceView>
        </Card>
        <AllowlistCard />
      </div>
      <CreateInviteDialog open={creating} onClose={() => setCreating(false)} onCreated={(invite) => setEnteredId(invite.id)} />
    </Page>
  );
}
