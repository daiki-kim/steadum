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

/**
 * Why a create failed. `invalid`: the address, shown at the field. `network`,
 * `server`, `conflict` (409), `rateLimited` (429): another try may pass, so
 * the submit button becomes the retry. `refused`: any other refusal (a 422
 * on something other than the address, 400/403/415): nothing on screen can fix it.
 */
type CreateFailure = "invalid" | "network" | "server" | "conflict" | "rateLimited" | "refused";

type CreateState =
  | { phase: "form"; email: string; sending: boolean; error: CreateFailure | null }
  | { phase: "created"; invite: Invite; link: string; copy: "idle" | "copied" | "failed" };

const initial: CreateState = { phase: "form", email: "", sending: false, error: null };

function failureOf(error: unknown): CreateFailure {
  if (!(error instanceof ApiError)) return "network";
  if (error.status === 429) return "rateLimited";
  switch (error.kind) {
    case "validation":
      return error.fields?.email !== undefined ? "invalid" : "refused";
    case "network":
    // A 401 here means the session could not be asked about (./access.ts): most likely offline.
    case "unauthenticated":
      return "network";
    case "server":
      return "server";
    case "conflict":
    case "version_conflict":
      return "conflict";
    default:
      return "refused";
  }
}

const RETRYABLE: ReadonlySet<CreateFailure> = new Set(["network", "server", "conflict", "rateLimited"]);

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
      const failure = failureOf(error);
      setState({ phase: "form", email, sending: false, error: failure });
      // A create whose answer was lost may still have issued a link nobody saw: re-read the list so it shows up and can be revoked.
      if (failure !== "invalid") void queryClient.invalidateQueries({ queryKey: INVITES_KEY });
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

  const retryable = state.phase === "form" && state.error !== null && RETRYABLE.has(state.error);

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
          <div className="admin-issue__actions">
            {/* In the button row, so it takes no room while idle. The one way to try again is the submit button, which says so (no second retry). */}
            <SaveStatus
              className="admin-issue__status"
              state={retryable ? "networkError" : state.error === "refused" ? "validationError" : "idle"}
              label={t("title")}
              message={t("failed")}
              reason={state.error === "server" || state.error === "network" ? state.error : undefined}
              detail={state.error === "conflict" ? t("conflict") : state.error === "rateLimited" ? t("rateLimited") : state.error === "refused" ? t("refused") : undefined}
            />
            <Button type="submit" busy={state.sending}>
              {state.sending ? t("submitting") : retryable ? t("retry") : t("submit")}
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
            <SaveStatus
              className="admin-issue__status"
              state={state.copy === "copied" ? "saved" : state.copy === "failed" ? "networkError" : "idle"}
              label={t("link")}
              message={state.copy === "copied" ? t("copied") : t("copyFailed")}
              detail={state.copy === "failed" ? t("copyFailedHint") : undefined}
            />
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
