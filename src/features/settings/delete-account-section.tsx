"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, apiFetch } from "@/client/api";
import { googleButtonWidth } from "@/client/google-button-width";
import { loadGoogleIdentityServices, type GoogleIdentityServices } from "@/client/google-identity";
import { receivedNow, watchNonceExpiry } from "@/client/nonce-expiry";
import { useUnsentForSignOut } from "@/client/use-save-field";
import { Button, Card, TextField } from "@/ui";

import "./delete-account.css";

const REAUTH_PATH = "/api/v1/auth/reauth";
const REAUTH_NONCE_PATH = "/api/v1/auth/reauth-nonce";
const DEV_REAUTH_PATH = "/api/v1/auth/dev-reauth";
const DELETION_PATH = "/api/v1/account/deletion";
/**
 * A re-authentication request. Only the development one is resent after a
 * connection failure; a Google one may already have used up its nonce, so
 * Google's button is set up again instead.
 */
type Attempt = { kind: "google"; credential: string } | { kind: "dev" };

/** `networkGoogle`: a Google attempt got no reply — it may have been accepted, using up its nonce, so it is never resent. */
type ReauthFailure = "denied" | "rateLimited" | "network" | "networkGoogle" | "googleUnavailable" | "expired";
type DeleteFailure = "network" | "server" | "expired";

type Step =
  | { step: "intro" }
  /** `notice`: why the user is (back) here — the token expired before the deletion was sent. */
  | { step: "reauth"; busy: boolean; failure: ReauthFailure | null; notice: "tokenExpired" | null }
  | { step: "confirm"; token: string; busy: boolean; failure: DeleteFailure | null };

export type DeleteAccountSectionProps = {
  /** From `GOOGLE_CLIENT_ID` at request time; null hides the Google button. */
  googleClientId: string | null;
  /** Development login is on: offers `POST /api/v1/auth/dev-reauth` instead of Google. */
  devLogin: boolean;
  loadGoogle?: () => Promise<GoogleIdentityServices>;
  /** After the account is gone. Default: a full load of the login screen with the completion notice. */
  onDeleted?: () => void;
};

// A full load, so no screen or cache of the deleted account stays in memory.
// eslint-disable-next-line @next/next/no-location-assign-relative-destination
const goToLogin = () => window.location.assign("/login?reason=deleted");

function reauthFailureOf(error: unknown, attempt: Attempt): ReauthFailure {
  const network = attempt.kind === "google" ? "networkGoogle" : "network";
  if (!(error instanceof ApiError)) return network;
  if (error.kind === "unauthenticated") return "expired";
  if (error.status === 429) return "rateLimited";
  if (error.kind === "forbidden") return "denied";
  return network;
}

function deleteFailureOf(error: unknown): DeleteFailure | "reauth" {
  if (!(error instanceof ApiError)) return "server";
  // No reply, or a gateway's (502/503/504): the deletion may have committed behind it, so the outcome is unknown.
  if (error.kind === "network" || [502, 503, 504].includes(error.status)) return "network";
  if (error.kind === "unauthenticated") return "expired";
  if (error.code === "reauth_required") return "reauth";
  return "server";
}

/**
 * Account deletion (spec 12.3): Google re-authentication → what is deleted and that it
 * cannot be undone → typed confirmation → `POST /api/v1/account/deletion`,
 * which deletes the account and all owned data and ends every session in one
 * transaction. A failure shows no completion and keeps the confirmation with a
 * retry (the same token: a resend after a lost reply is answered 200 again).
 * Unsent changes on this device are named in the confirmation and discarded
 * once the account is gone.
 */
export function DeleteAccountSection({ googleClientId, devLogin, loadGoogle = loadGoogleIdentityServices, onDeleted = goToLogin }: DeleteAccountSectionProps) {
  const t = useTranslations("accountDeletion");
  const locale = useLocale();
  const unsent = useUnsentForSignOut();
  const [state, setState] = useState<Step>({ step: "intro" });
  const [typed, setTyped] = useState("");
  const [lastAttempt, setLastAttempt] = useState<Attempt | null>(null);
  const [googleReady, setGoogleReady] = useState(false);
  const [googleLoad, setGoogleLoad] = useState(0);
  const googleHost = useRef<HTMLDivElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const startActions = useRef<HTMLDivElement>(null);
  const focusOnStep = useRef(false);
  const confirmActions = useRef<HTMLDivElement>(null);
  // The busy delete button is disabled (and a pressed Retry disappears), so the focus falls to <body>.
  const focusAfterFailure = useRef(false);

  const phrase = t("confirmPhrase");
  const currentStep = state.step;

  // Each step's heading takes the focus when the user moves to it (and the start button when cancelled).
  useEffect(() => {
    if (!focusOnStep.current) return;
    focusOnStep.current = false;
    if (currentStep === "intro") startActions.current?.querySelector("button")?.focus();
    else stepHeading.current?.focus();
  }, [currentStep]);

  const confirmFailure = state.step === "confirm" ? state.failure : null;
  useEffect(() => {
    if (!confirmFailure || !focusAfterFailure.current) return;
    focusAfterFailure.current = false;
    confirmActions.current?.querySelector("button")?.focus();
  }, [confirmFailure]);

  const moveTo = (next: Step) => {
    focusOnStep.current = true;
    setState(next);
  };

  /** Removes Google's button; a focus inside it moves to the step's heading instead of falling to <body>. */
  const clearGoogleButton = useCallback(() => {
    const host = googleHost.current;
    if (!host) return;
    if (host.contains(document.activeElement)) stepHeading.current?.focus();
    host.replaceChildren();
  }, []);

  // While an attempt is in flight the button is not set up again; a refresh that falls due then waits for the reply.
  const attemptInFlight = useRef(false);
  const refreshDue = useRef(false);

  const reauthenticate = useCallback(async (attempt: Attempt) => {
    setLastAttempt(attempt);
    attemptInFlight.current = true;
    // The button carries this attempt's nonce, which the server uses up on success: it is not pressed twice.
    if (attempt.kind === "google") clearGoogleButton();
    setState((prev) => (prev.step === "reauth" ? { ...prev, busy: true, failure: null } : prev));
    try {
      const { data } = await apiFetch<{ reauthToken: string }>(
        attempt.kind === "dev"
          ? { method: "POST", path: DEV_REAUTH_PATH }
          : { method: "POST", path: REAUTH_PATH, body: { credential: attempt.credential } },
      );
      setTyped("");
      focusOnStep.current = true;
      setState({ step: "confirm", token: data.reauthToken, busy: false, failure: null });
    } catch (error) {
      setState((prev) => (prev.step === "reauth" ? { ...prev, busy: false, failure: reauthFailureOf(error, attempt) } : prev));
      // Refused, limited or unanswered, the nonce may be stale or used: Google's button is set up again with a new one.
      if (attempt.kind === "google" || refreshDue.current) setGoogleLoad((n) => n + 1);
    } finally {
      attemptInFlight.current = false;
      refreshDue.current = false;
    }
  }, [clearGoogleButton]);

  const inReauth = currentStep === "reauth";
  useEffect(() => {
    if (!inReauth || !googleClientId) return;
    let cancelled = false;
    let stopWatching = () => {};
    setGoogleReady(false);
    // No button with the previous nonce stays pressable while the new one is fetched.
    clearGoogleButton();
    // The server's one-time nonce goes into the Google token, so an older token cannot re-authenticate.
    // Its validity is counted from when it arrived on this device, never compared with the server's absolute time.
    const nonce = apiFetch<{ nonce: string; expiresInSeconds?: unknown }>({ method: "POST", path: REAUTH_NONCE_PATH }).then(({ data }) => ({
      ...data,
      receivedAt: receivedNow(),
    }));
    Promise.all([loadGoogle(), nonce]).then(
      ([gis, { nonce: nonceValue, expiresInSeconds, receivedAt }]) => {
        if (cancelled) return;
        gis.initialize({
          client_id: googleClientId,
          callback: ({ credential }) => void reauthenticate({ kind: "google", credential }),
          ux_mode: "popup",
          auto_select: false,
          nonce: nonceValue,
        });
        if (googleHost.current) {
          gis.renderButton(googleHost.current, { theme: "filled_black", size: "large", shape: "pill", text: "continue_with", width: googleButtonWidth(googleHost.current), locale });
        }
        setGoogleReady(true);
        // Before the nonce expires, the button is set up again with a new one (a stale one would only be refused).
        stopWatching = watchNonceExpiry(receivedAt, expiresInSeconds, () => {
          if (cancelled) return false;
          if (attemptInFlight.current) refreshDue.current = true;
          else setGoogleLoad((n) => n + 1);
          return true;
        });
      },
      (error: unknown) => {
        if (cancelled) return;
        const failure: ReauthFailure = error instanceof ApiError && error.kind === "unauthenticated" ? "expired" : "googleUnavailable";
        setState((prev) => (prev.step === "reauth" ? { ...prev, failure } : prev));
      },
    );
    return () => {
      cancelled = true;
      stopWatching();
    };
  }, [inReauth, googleClientId, loadGoogle, locale, reauthenticate, clearGoogleButton, googleLoad]);

  const retryReauth = () => {
    if (state.step !== "reauth") return;
    // The pressed Retry disappears; the step's heading (always there) keeps the focus in the card.
    stepHeading.current?.focus();
    if (state.failure === "googleUnavailable") {
      setState({ ...state, failure: null });
      setGoogleLoad((n) => n + 1);
    } else if (state.failure === "network" && lastAttempt?.kind === "dev") void reauthenticate(lastAttempt);
    // A refused Google attempt has already set the button up again with a new nonce.
    else setState({ ...state, failure: null });
  };

  const remove = async (token: string) => {
    setState({ step: "confirm", token, busy: true, failure: null });
    try {
      await apiFetch({ method: "POST", path: DELETION_PATH, body: { reauthToken: token } });
    } catch (error) {
      const failure = deleteFailureOf(error);
      if (failure === "reauth") moveTo({ step: "reauth", busy: false, failure: null, notice: "tokenExpired" });
      else {
        focusAfterFailure.current = true;
        setState({ step: "confirm", token, busy: false, failure });
      }
      return;
    }
    // The account is gone: what this device still holds for it must not be resent or shown to the next person.
    unsent.clear();
    onDeleted();
  };

  const cancel = () => {
    setTyped("");
    setLastAttempt(null);
    moveTo({ step: "intro" });
  };

  const exportPrompt = (
    <p className="settings-delete__export">
      {/* The export is its own page (DESIGN-6): a move, so a button-shaped link. */}
      <Link className="ui-button ui-button--secondary settings-delete__link" href="/settings/export">
        {t("exportLink")}
      </Link>
    </p>
  );

  let body;
  if (state.step === "intro") {
    body = (
      <div className="settings-field">
        <p className="ui-field__hint">{t("description")}</p>
        {exportPrompt}
        <div className="settings-delete__actions" ref={startActions}>
          <Button variant="danger" onClick={() => moveTo({ step: "reauth", busy: false, failure: null, notice: null })}>
            {t("start")}
          </Button>
        </div>
      </div>
    );
  } else if (state.step === "reauth") {
    const failureText: Record<ReauthFailure, string> = {
      denied: t("reauthDenied"),
      rateLimited: t("reauthRateLimited"),
      network: t("reauthNetwork"),
      networkGoogle: t("reauthNetworkGoogle"),
      googleUnavailable: t("reauthGoogleUnavailable"),
      expired: t("expired"),
    };
    // Google's button is being set up — also again after a refused attempt, whose failure stays shown
    // meanwhile — and nothing has stopped it (Google unavailable, the session ended).
    const googleLoading = !googleReady && state.failure !== "googleUnavailable" && state.failure !== "expired";
    body = (
      <div className="settings-field">
        <h2 className="settings-delete__step" ref={stepHeading} tabIndex={-1}>
          {t("reauthTitle")}
        </h2>
        {state.notice === "tokenExpired" ? (
          <p className="settings-delete__notice" role="status">
            {t("reauthExpired")}
          </p>
        ) : null}
        <p className="ui-field__hint">{t("reauthBody")}</p>
        {googleClientId ? (
          <div
            className="settings-delete__google"
            role="group"
            aria-label={t("reauthGoogleLabel")}
            aria-busy={googleLoading ? true : undefined}
            hidden={state.failure === "googleUnavailable"}
          >
            {googleLoading ? <span className="ui-field__hint">{t("reauthGoogleLoading")}</span> : null}
            {/* GIS owns this node's children; React never renders into it. */}
            <div ref={googleHost} className="settings-delete__google-button ui-google-frame-host" />
          </div>
        ) : null}
        {devLogin ? (
          <div className="settings-field">
            <div className="settings-delete__actions">
              <Button variant="secondary" busy={state.busy} onClick={() => void reauthenticate({ kind: "dev" })}>
                {t("reauthDev")}
              </Button>
            </div>
            <p className="ui-field__hint">{t("reauthDevHint")}</p>
          </div>
        ) : null}
        {!googleClientId && !devLogin ? (
          <p className="ui-field__error" role="alert">
            {t("reauthUnconfigured")}
          </p>
        ) : null}
        <div role="status" aria-live="polite">
          {state.busy ? <p className="ui-field__hint">{t("reauthVerifying")}</p> : null}
          {state.failure === "expired" ? (
            <p className="ui-field__error">
              {t("expired")}{" "}
              <a className="ui-button ui-button--ghost" href="/login?reason=expired">
                {t("signInAgain")}
              </a>
            </p>
          ) : state.failure ? (
            <p className="ui-field__error">
              {failureText[state.failure]}
              {/* No reply to a Google attempt: the way on is Google's button (set up again with a new nonce), not a resend. */}
              {state.failure === "networkGoogle" ? null : (
                <>
                  {" "}
                  <Button variant="ghost" onClick={retryReauth}>
                    {t("retry")}
                  </Button>
                </>
              )}
            </p>
          ) : null}
        </div>
        <div className="settings-delete__actions">
          {/* Outlined, so it lines up with the sign-in button above it (FIX-30). */}
          <Button variant="secondary" onClick={cancel}>
            {t("cancel")}
          </Button>
        </div>
      </div>
    );
  } else {
    const token = state.token;
    const matches = typed.trim() === phrase;
    body = (
      <div className="settings-field">
        <h2 className="settings-delete__step" ref={stepHeading} tabIndex={-1}>
          {t("confirmTitle")}
        </h2>
        <ul className="settings-delete__items">
          <li>{t("itemProfile")}</li>
          <li>{t("itemWorkouts")}</li>
          <li>{t("itemMeals")}</li>
          <li>{t("itemBody")}</li>
          <li>{t("itemSessions")}</li>
        </ul>
        <p className="ui-field__hint">{t("notDeleted")}</p>
        <p className="ui-field__hint">{t("backups")}</p>
        <p className="settings-delete__warning">{t("irreversible")}</p>
        {unsent.hasUnsent ? <p className="settings-delete__warning">{t("unsent")}</p> : null}
        {exportPrompt}
        <p className="ui-field__hint">{t("reauthValidity")}</p>
        <form
          className="settings-field"
          onSubmit={(event) => {
            event.preventDefault();
            if (matches && !state.busy) void remove(token);
          }}
        >
          <TextField
            label={t("confirmLabel", { phrase })}
            hint={matches ? undefined : t("confirmMismatch", { phrase })}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
          />
          <div role="status" aria-live="polite">
            {state.failure === "expired" ? (
              <p className="ui-field__error">
                {t("expired")}{" "}
                <a className="ui-button ui-button--ghost" href="/login?reason=expired">
                  {t("signInAgain")}
                </a>
              </p>
            ) : state.failure ? (
              <p className="ui-field__error">
                {state.failure === "network" ? t("failedNetwork") : t("failedServer")}{" "}
                <Button variant="ghost" disabled={!matches} onClick={() => void remove(token)}>
                  {t("retry")}
                </Button>
              </p>
            ) : null}
          </div>
          <div className="settings-delete__actions" ref={confirmActions}>
            <Button type="submit" variant="danger" busy={state.busy} disabled={!matches}>
              {state.busy ? t("deleting") : t("delete")}
            </Button>
            <Button variant="ghost" disabled={state.busy} onClick={cancel}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <Card className="settings-card" data-testid="account-deletion" data-step={state.step}>
      {body}
    </Card>
  );
}
