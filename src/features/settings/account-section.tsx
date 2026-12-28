"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { apiFetch } from "@/client/api";
import { useUnsentForSignOut } from "@/client/use-save-field";
import { Button, Card, Loading } from "@/ui";
import { ConfirmDialog } from "@/ui/save";

type SessionUser = { id: string; email: string };

export const SESSION_QUERY = ["auth-session"];

/**
 * Google account information (spec 12.1) and sign-out. Signing out ends this
 * device's session only (B-004). Unsent changes are not dropped silently: the
 * user confirms first, then the queue is cleared before the session ends, so
 * the next person at this browser never sees or resends them (B-006).
 */
export function AccountSection() {
  const t = useTranslations("settings");
  const tSignOut = useTranslations("signOut");
  const unsent = useUnsentForSignOut();
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<"idle" | "pending" | "failed">("idle");
  // Unsent changes were discarded on the way out: a failed sign-out must say so.
  const [discarded, setDiscarded] = useState(false);
  const session = useQuery({
    queryKey: SESSION_QUERY,
    queryFn: async () => (await apiFetch<{ user: SessionUser }>({ method: "GET", path: "/api/v1/auth/session" })).data.user,
  });

  const signOut = async () => {
    setStatus("pending");
    try {
      await apiFetch({ method: "POST", path: "/api/v1/auth/logout" });
    } catch {
      setStatus("failed");
      return;
    }
    // A full load, so no screen or cache of the signed-in app stays in memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login");
  };

  const signOutOrAsk = () => {
    if (unsent.unsentNow()) {
      setConfirming(true);
      return;
    }
    // Nothing to lose, but the queue may still hold what is not counted as unsent (a refused start
    // waiting for its question): cleared too, so the next sign-in at this browser does not ask it (QA-6).
    unsent.clear();
    void signOut();
  };

  return (
    <Card title={t("account")} region>
      <div className="settings-field">
        <p className="ui-field__label">{t("googleAccount")}</p>
        {session.isPending ? (
          <Loading />
        ) : session.isError ? (
          <p className="settings-account__unavailable" role="alert">
            {t("googleAccountUnavailable")}{" "}
            <Button variant="ghost" onClick={() => void session.refetch()}>
              {t("retry")}
            </Button>
          </p>
        ) : (
          <p className="settings-account__email" data-testid="google-account">
            {session.data.email}
          </p>
        )}
      </div>
      <div className="settings-field">
        <Button variant="secondary" className="settings-account__logout" busy={status === "pending"} onClick={signOutOrAsk}>
          {status === "pending" ? t("loggingOut") : t("logout")}
        </Button>
        <div role="status" aria-live="polite">
          {status === "failed" ? <p className="ui-field__error">{discarded ? t("logoutFailedDiscarded") : t("logoutFailed")}</p> : null}
        </div>
      </div>
      {/*
       * The queue keeps sending while this is open: a connection that comes back sends the unsent
       * changes. The question follows what is unsent now, so "Discard and sign out" is never offered
       * for changes that were saved meanwhile, and a sign-out with nothing left discards nothing (QA-6).
       * The description is a live region from the start; only its text changes.
       */}
      <ConfirmDialog
        open={confirming}
        title={unsent.hasUnsent ? t("logoutConfirmTitle") : tSignOut("savedTitle")}
        description={<span role="status">{unsent.hasUnsent ? t("logoutConfirmBody") : tSignOut("savedBody")}</span>}
        confirmLabel={unsent.hasUnsent ? t("logoutConfirm") : t("logout")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          // What is unsent when the button is pressed, not at the last render.
          if (unsent.unsentNow()) setDiscarded(true);
          unsent.clear();
          void signOut();
        }}
      />
    </Card>
  );
}
