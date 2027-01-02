"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Card, EmptyState, FloatingAction, Page, ResourceView } from "@/ui";

import { CreateInviteDialog } from "./create-invite-dialog";
import { InviteList } from "./invite-list";
import { useInvites } from "./queries";

import "./admin.css";

/**
 * `/admin/invites` (spec 4.4, DESIGN-9): the admin's invite links (create, copy right after
 * creating, revoke). Only the admin reaches it (src/app/admin/layout.tsx).
 */
export function InvitesScreen() {
  const t = useTranslations("admin.invites");
  const invites = useInvites();
  const [creating, setCreating] = useState(false);
  const [enteredId, setEnteredId] = useState<string | null>(null);

  return (
    <Page title={t("title")} primary={<FloatingAction onClick={() => setCreating(true)}>{t("create")}</FloatingAction>}>
      <Card>
        <ResourceView query={invites} headingLevel={2}>
          {(list) =>
            list.length === 0 ? (
              // No action: the create is the screen's primary, already on screen (FIX-27).
              <EmptyState headingLevel={2} title={t("emptyTitle")} />
            ) : (
              <InviteList invites={list} enteredId={enteredId} />
            )
          }
        </ResourceView>
      </Card>
      <CreateInviteDialog open={creating} onClose={() => setCreating(false)} onCreated={(invite) => setEnteredId(invite.id)} />
    </Page>
  );
}
