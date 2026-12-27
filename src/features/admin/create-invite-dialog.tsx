"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";

import { ApiError, apiFetch } from "@/client/api";
import { Button, Dialog, TextField } from "@/ui";
import { SaveStatus } from "@/ui/save";

import { leaveIfAccessLost, mayBeAccessLost } from "./access";
import { useAdminDate } from "./format";
import { INVITES_KEY, INVITES_PATH, inviteLink, type CreatedInvite, type Invite } from "./model";

type CreateState =
  | { phase: "form"; email: string; sending: boolean; error: "invalid" | "network" | "server" | null }
  | { phase: "created"; invite: Invite; link: string; copy: "idle" | "copied" | "failed" };

const initial: CreateState = { phase: "form", email: "", sending: false, error: null };

export type CreateInviteDialogProps = {
  open: boolean;
  onClose: () => void;
  /** The invite just issued, so its row can enter the list (DESIGN.md Motion). */
  onCreated: (invite: Invite) => void;
};

/**
 * Issues one invite link (spec 4.4), optionally bound to an address. The link
 * carries the token, which the server never shows again, so it lives only in
 * this dialog's state: shown with a copy button right after the create and
 * dropped once the dialog has closed. A lost link is revoked and a new one
 * issued. Not queued for later: a create needs the server's answer (the link)
 * while the admin waits, so a failure keeps the address and offers a retry.
 */
export function CreateInviteDialog({ open, onClose, onCreated }: CreateInviteDialogProps) {
  const t = useTranslations("admin.create");
  const queryClient = useQueryClient();
  const date = useAdminDate();
  const [state, setState] = useState<CreateState>(initial);
  const linkId = useId();

  const create = async () => {
    if (state.phase !== "form" || state.sending) return;
    const email = state.email;
    setState({ ...state, sending: true, error: null });
    try {
      const { data } = await apiFetch<CreatedInvite>({ method: "POST", path: INVITES_PATH, body: email.trim() === "" ? {} : { email } });
      queryClient.setQueryData<Invite[]>(INVITES_KEY, (list) => (list ? [data.invite, ...list.filter((item) => item.id !== data.invite.id)] : list));
      void queryClient.invalidateQueries({ queryKey: INVITES_KEY });
      onCreated(data.invite);
      setState({ phase: "created", invite: data.invite, link: inviteLink(window.location.origin, data.path), copy: "idle" });
    } catch (error) {
      if (mayBeAccessLost(error) && (await leaveIfAccessLost())) return;
      const invalid = error instanceof ApiError && error.kind === "validation" && error.fields?.email !== undefined;
      setState({ phase: "form", email, sending: false, error: invalid ? "invalid" : error instanceof ApiError && error.kind === "server" ? "server" : "network" });
      // A create whose answer was lost may still have issued a link nobody saw: re-read the list so it shows up and can be revoked.
      if (!invalid) void queryClient.invalidateQueries({ queryKey: INVITES_KEY });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void create();
  };

  const copy = async () => {
    if (state.phase !== "created") return;
    try {
      await navigator.clipboard.writeText(state.link);
      setState({ ...state, copy: "copied" });
    } catch {
      // Refused (permissions, an insecure origin): the link is selected for copying by hand.
      setState({ ...state, copy: "failed" });
      const input = document.getElementById(linkId);
      if (input instanceof HTMLInputElement) {
        input.focus();
        input.select();
      }
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={state.phase === "created" ? t("createdTitle") : t("title")}
      // The token leaves memory once the dialog is gone; the next opening starts empty.
      onExited={() => setState(initial)}
    >
      {state.phase === "form" ? (
        <form className="admin-issue" noValidate onSubmit={submit}>
          <TextField
            type="email"
            label={t("email")}
            autoComplete="off"
            maxLength={254}
            value={state.email}
            onChange={(event) => setState({ ...state, email: event.target.value, error: state.error === "invalid" ? null : state.error })}
            error={state.error === "invalid" ? t("emailInvalid") : undefined}
          />
          {/* The one way to try again is the submit button, which says so (no second retry). */}
          <SaveStatus
            state={state.error === "network" || state.error === "server" ? "networkError" : "idle"}
            label={t("title")}
            reason={state.error === "server" ? "server" : state.error === "network" ? "network" : undefined}
          />
          <div className="admin-issue__actions">
            <Button type="submit" busy={state.sending}>
              {state.sending ? t("submitting") : state.error === "network" || state.error === "server" ? t("retry") : t("submit")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="admin-issue">
          <p className="admin-issue__target">{t("target", { name: state.invite.email ?? t("anyAddress"), expires: date(state.invite.expiresAt) })}</p>
          <TextField id={linkId} label={t("link")} readOnly value={state.link} onFocus={(event) => event.target.select()} />
          <p className="ui-field__hint">{t("shownOnce")}</p>
          <div className="admin-issue__actions">
            {/* In the button row, so it takes no room while empty; mounted before any text goes in. */}
            <p className="admin-issue__copy" role="status" data-state={state.copy}>
              {state.copy === "copied" ? (
                <>
                  <span aria-hidden="true">✓ </span>
                  {t("copied")}
                </>
              ) : state.copy === "failed" ? (
                <>
                  <span aria-hidden="true">! </span>
                  {t("copyFailed")}
                </>
              ) : null}
            </p>
            <Button variant="secondary" onClick={onClose}>
              {t("done")}
            </Button>
            <Button onClick={() => void copy()}>{t("copy")}</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
