"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { ApiError, apiFetch, newIdempotencyKey } from "@/client/api";
import type { SaveState } from "@/client/save-state";
import { Badge, Button, List, ListRow } from "@/ui";
import { ConfirmDialog, SaveStatus, type SaveFailureReason } from "@/ui/save";

import { leaveIfAccessLost, mayBeAccessLost } from "./access";
import { useAdminDate } from "./format";
import { INVITES_KEY, invitePath, type Invite } from "./model";

/**
 * A revoke in this tab. `key` is kept for the retry, so the server can tell it
 * is the same request. Once it has landed nothing is left to say: the badge
 * shows the invite revoked (`done`).
 */
type Revoke =
  | { phase: "idle" | "done" | "conflict" }
  | { phase: "pending"; key: string; version: number }
  | { phase: "failed"; key: string; version: number; reason: SaveFailureReason };

const STATE: Record<Revoke["phase"], SaveState> = { idle: "idle", done: "idle", pending: "saving", failed: "networkError", conflict: "conflict" };

function isInvite(value: unknown): value is Invite {
  return typeof value === "object" && value !== null && typeof (value as Invite).id === "string" && typeof (value as Invite).status === "string";
}

function InviteRow({ invite, entered }: { invite: Invite; entered: boolean }) {
  const t = useTranslations("admin.invites");
  const date = useAdminDate();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [revoke, setRevoke] = useState<Revoke>({ phase: "idle" });
  const name = invite.email ?? t("anyAddress");

  const replace = (next: Invite) => queryClient.setQueryData<Invite[]>(INVITES_KEY, (list) => list?.map((item) => (item.id === next.id ? next : item)));

  const send = async (key: string, version: number) => {
    setRevoke({ phase: "pending", key, version });
    try {
      const { data } = await apiFetch<Invite>({ method: "DELETE", path: invitePath(invite.id), body: { version }, idempotencyKey: key });
      replace(data);
      setRevoke({ phase: "done" });
    } catch (error) {
      if (mayBeAccessLost(error) && (await leaveIfAccessLost())) return;
      if (error instanceof ApiError && (error.kind === "version_conflict" || error.kind === "conflict" || error.kind === "not_found")) {
        // Used or changed meanwhile, or gone with the account that used it: show what the server holds now.
        if (isInvite(error.current)) replace(error.current);
        setRevoke({ phase: "conflict" });
      } else {
        setRevoke({ phase: "failed", key, version, reason: error instanceof ApiError && error.kind === "server" ? "server" : "network" });
        return;
      }
    }
    void queryClient.invalidateQueries({ queryKey: INVITES_KEY });
  };

  // The revoke button goes away with each outcome: focus goes to the row (its badge says what happened),
  // or to the retry of a revoke that got no answer.
  useEffect(() => {
    if (revoke.phase !== "done" && revoke.phase !== "conflict" && revoke.phase !== "failed") return;
    const row = document.querySelector<HTMLElement>(`[data-invite-id="${invite.id}"]`);
    const target = revoke.phase === "failed" ? row?.querySelector<HTMLElement>(".ui-save-status__action") : row;
    target?.focus();
  }, [revoke.phase, invite.id]);

  return (
    <ListRow
      data-invite-id={invite.id}
      tabIndex={-1}
      title={name}
      meta={t("dates", { created: date(invite.createdAt), expires: date(invite.expiresAt) })}
      badges={<Badge tone={invite.status === "active" ? "accent" : undefined}>{t(`status.${invite.status}`)}</Badge>}
      entered={entered}
      actions={
        invite.status === "active" && revoke.phase !== "failed" ? (
          <Button variant="secondary" aria-label={t("revokeLabel", { name })} busy={revoke.phase === "pending"} onClick={() => setConfirming(true)}>
            {t("revoke")}
          </Button>
        ) : undefined
      }
      status={
        <SaveStatus
          state={STATE[revoke.phase]}
          label={name}
          // A revoke keeps no input: its own words, not the save's "saving" and "input is kept".
          message={revoke.phase === "pending" ? t("revoking") : revoke.phase === "failed" ? t("revokeFailed") : undefined}
          reason={revoke.phase === "failed" ? revoke.reason : undefined}
          onRetry={revoke.phase === "failed" ? () => void send(revoke.key, revoke.version) : undefined}
        />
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
