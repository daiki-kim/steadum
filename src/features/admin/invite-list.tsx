"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { ApiError, apiFetch, newIdempotencyKey } from "@/client/api";
import { Badge, Button, List, ListRow, type BadgeTone } from "@/ui";
import { ConfirmDialog } from "@/ui/save";

import { useAdminDate } from "./format";
import { INVITES_KEY, invitePath, type Invite, type InviteStatus } from "./model";

const BADGE_TONE: Record<InviteStatus, BadgeTone | undefined> = { active: "accent", used: undefined, expired: "archived", revoked: "archived" };

/** A revoke in this tab: `key` is kept for a retry, so the server can tell it is the same request. */
type Revoke = { phase: "idle" } | { phase: "pending" | "failed"; key: string; version: number } | { phase: "done" | "conflict" };

function isInvite(value: unknown): value is Invite {
  return typeof value === "object" && value !== null && typeof (value as Invite).id === "string" && typeof (value as Invite).status === "string";
}

function InviteRow({ invite, entered }: { invite: Invite; entered: boolean }) {
  const t = useTranslations("admin.invites");
  const date = useAdminDate();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [revoke, setRevoke] = useState<Revoke>({ phase: "idle" });
  const statusRef = useRef<HTMLParagraphElement>(null);
  const name = invite.email ?? t("anyAddress");

  const replace = (next: Invite) => queryClient.setQueryData<Invite[]>(INVITES_KEY, (list) => list?.map((item) => (item.id === next.id ? next : item)));

  const send = async (key: string, version: number) => {
    setRevoke({ phase: "pending", key, version });
    try {
      const { data } = await apiFetch<Invite>({ method: "DELETE", path: invitePath(invite.id), body: { version }, idempotencyKey: key });
      replace(data);
      setRevoke({ phase: "done" });
    } catch (error) {
      if (!(error instanceof ApiError && (error.kind === "version_conflict" || error.kind === "conflict" || error.kind === "not_found"))) {
        setRevoke({ phase: "failed", key, version });
        return;
      }
      // Used, revoked or changed meanwhile (lessons: a refused one-time operation re-reads its target).
      if (isInvite(error.current)) replace(error.current);
      setRevoke({ phase: "conflict" });
    }
    void queryClient.invalidateQueries({ queryKey: INVITES_KEY });
  };

  // The revoke button is gone once the revoke has an outcome: focus goes to the line that says what happened.
  const settled = revoke.phase === "done" || revoke.phase === "conflict" || revoke.phase === "failed";
  useEffect(() => {
    if (settled) statusRef.current?.focus();
  }, [settled]);

  const message =
    revoke.phase === "pending"
      ? t("revoking")
      : revoke.phase === "done"
        ? t("revoked")
        : revoke.phase === "conflict"
          ? t("revokeConflict")
          : revoke.phase === "failed"
            ? t("revokeFailed")
            : "";

  return (
    <ListRow
      data-invite-id={invite.id}
      title={name}
      meta={t("dates", { created: date(invite.createdAt), expires: date(invite.expiresAt) })}
      badges={<Badge tone={BADGE_TONE[invite.status]}>{t(`status.${invite.status}`)}</Badge>}
      entered={entered}
      actions={
        invite.status === "active" && revoke.phase !== "failed" ? (
          <Button variant="secondary" aria-label={t("revokeLabel", { name })} busy={revoke.phase === "pending"} onClick={() => setConfirming(true)}>
            {t("revoke")}
          </Button>
        ) : undefined
      }
      status={
        <>
          {/* data-state="idle" lets the shared row close the empty slot up (src/ui list-row styles). */}
          <p className="admin-invite__status" role="status" tabIndex={-1} ref={statusRef} data-state={revoke.phase}>
            {message}
          </p>
          {revoke.phase === "failed" ? (
            <Button variant="secondary" onClick={() => void send(revoke.key, revoke.version)}>
              {t("retry")}
            </Button>
          ) : null}
        </>
      }
    >
      <ConfirmDialog
        open={confirming}
        title={t("confirmTitle")}
        description={t("confirmBody", { name, expires: date(invite.expiresAt) })}
        confirmLabel={t("revoke")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          // The version on screen when the admin confirmed (lessons: deletes send what was shown).
          void send(newIdempotencyKey(), invite.version);
        }}
      />
    </ListRow>
  );
}

export function InviteList({ invites, enteredId }: { invites: Invite[]; enteredId: string | null }) {
  const t = useTranslations("admin.invites");
  return (
    <List columns={2} aria-label={t("listLabel")}>
      {invites.map((invite) => (
        <InviteRow key={invite.id} invite={invite} entered={invite.id === enteredId} />
      ))}
    </List>
  );
}
