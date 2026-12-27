"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch } from "@/client/api";
import { loadGoogleIdentityServices, type GoogleIdentityServices } from "@/client/google-identity";
import { receivedNow, watchNonceExpiry } from "@/client/nonce-expiry";
import { PolicyLinks } from "@/features/legal";
import { Button } from "@/ui/button";
import { Logo } from "@/ui/logo/logo";
import { BetaLabel } from "@/ui/shell/beta-label";

export type { GoogleIdentityServices };

/** `nonceUnavailable`: the server did not hand out the login nonce, so Google's button cannot be set up. */
type Failure = "denied" | "network" | "rateLimited" | "googleUnavailable" | "nonceUnavailable";

const LOGIN_NONCE_PATH = "/api/v1/auth/login-nonce";

/** Google's button is an iframe exactly as wide as asked; this is its width where the card has room. */
const GOOGLE_BUTTON_WIDTH = 280;

/**
 * The width to ask Google for: never more than the button's row inside the card, which is narrower than
 * 280px on a 320px phone, where a wider button stuck out of the card and the page scrolled sideways (FIX-19).
 * An unmeasured row (0, no layout) gets the usual width.
 */
function googleButtonWidth(host: HTMLElement): number {
  const room = Math.floor(host.parentElement?.clientWidth ?? 0);
  return room > 0 ? Math.min(GOOGLE_BUTTON_WIDTH, room) : GOOGLE_BUTTON_WIDTH;
}

/** A sign-in request; a connection failure retries the same one. */
type Attempt = { kind: "google"; credential: string } | { kind: "dev" };

export type LoginPanelProps = {
  /** From `GOOGLE_CLIENT_ID` at request time (not baked into the build, B-070). */
  googleClientId: string | null;
  devLogin: boolean;
  /** `expired`: a stale session sent the user here. `deleted`: the withdrawal (B-051) just completed. */
  reason: "expired" | "deleted" | null;
  loadGoogle?: () => Promise<GoogleIdentityServices>;
  onSignedIn?: () => void;
};

/** The login nonce could not be fetched (offline, or the server failed). */
class NonceUnavailable extends Error {}

// A full page load, so the guarded (app) layout renders with the new session cookie.
// eslint-disable-next-line @next/next/no-location-assign-relative-destination
const goToToday = () => window.location.assign("/today");

async function post(attempt: Attempt): Promise<Response> {
  if (attempt.kind === "dev") return fetch("/api/v1/auth/dev-login", { method: "POST" });
  return fetch("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential: attempt.credential }),
  });
}

/** 401/403 is the common rejection; 429 the rate limit; anything else (5xx, offline) a connection failure. */
function failureOf(status: number): Failure {
  if (status === 429) return "rateLimited";
  if (status === 401 || status === 403) return "denied";
  return "network";
}

export function LoginPanel({ googleClientId, devLogin, reason, loadGoogle = loadGoogleIdentityServices, onSignedIn = goToToday }: LoginPanelProps) {
  const t = useTranslations("login");
  const tDeletion = useTranslations("accountDeletion");
  const locale = useLocale();
  const host = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [lastAttempt, setLastAttempt] = useState<Attempt | null>(null);
  const [busy, setBusy] = useState(false);
  /** The `googleLoad` whose button is on screen: a new load is not ready until its nonce and script arrive. */
  const [readyLoad, setReadyLoad] = useState<number | null>(null);
  /** Bumped to (re)load Google's script. */
  const [googleLoad, setGoogleLoad] = useState(0);

  /** Removes Google's button (GIS owns the host's children); a focus inside it moves to the card's heading. */
  const clearGoogleButton = useCallback(() => {
    const node = host.current;
    if (!node) return;
    if (node.contains(document.activeElement)) heading.current?.focus();
    node.replaceChildren();
  }, []);

  // While a sign-in is in flight the button is not set up again; a nonce refresh that falls due then waits for the reply.
  const attemptInFlight = useRef(false);
  const refreshDue = useRef(false);

  const send = useCallback(
    async (attempt: Attempt) => {
      setBusy(true);
      setFailure(null);
      setLastAttempt(attempt);
      attemptInFlight.current = true;
      let refused = false;
      try {
        const response = await post(attempt);
        if (response.ok) onSignedIn();
        else {
          const next = failureOf(response.status);
          refused = next !== "network";
          setFailure(next);
        }
      } catch {
        setFailure("network");
      } finally {
        setBusy(false);
        attemptInFlight.current = false;
        // A refused Google sign-in may have been refused for its nonce (expired, or the login cookie
        // changed): the button is set up again with a new one. A connection failure keeps it, so Retry
        // can resend the same credential with the nonce it carries.
        if ((refused && attempt.kind === "google") || refreshDue.current) setGoogleLoad((n) => n + 1);
        refreshDue.current = false;
      }
    },
    [onSignedIn],
  );

  useEffect(() => {
    // No client id: no Google button at all (development uses its own sign-in; see notConfigured below).
    if (!googleClientId) return;
    let cancelled = false;
    let stopWatching = () => {};
    // No button with the previous nonce stays pressable while the new one is fetched.
    clearGoogleButton();
    const fail = (next: Failure) => {
      if (cancelled) return;
      setReadyLoad(null);
      setFailure(next);
    };
    // The server's nonce goes into Google's token, which the login then accepts only from this browser
    // (src/server/auth/login-nonce.ts). Its validity is counted from when it arrived on this device.
    const nonce = apiFetch<{ nonce: string; expiresInSeconds?: unknown }>({ method: "POST", path: LOGIN_NONCE_PATH }).then(
      ({ data }) => ({ ...data, receivedAt: receivedNow() }),
      () => Promise.reject(new NonceUnavailable()),
    );
    Promise.all([loadGoogle(), nonce]).then(
      ([gis, { nonce: nonceValue, expiresInSeconds, receivedAt }]) => {
        if (cancelled) return;
        gis.initialize({
          client_id: googleClientId,
          callback: ({ credential }) => void send({ kind: "google", credential }),
          ux_mode: "popup",
          auto_select: false,
          nonce: nonceValue,
        });
        if (host.current) {
          gis.renderButton(host.current, { theme: "filled_black", size: "large", shape: "pill", text: "signin_with", width: googleButtonWidth(host.current), locale });
        }
        setReadyLoad(googleLoad);
        // Before the nonce expires, the button is set up again with a new one (a stale one would only be refused).
        stopWatching = watchNonceExpiry(receivedAt, expiresInSeconds, () => {
          if (cancelled) return false;
          if (attemptInFlight.current) refreshDue.current = true;
          else setGoogleLoad((n) => n + 1);
          return true;
        });
      },
      (error: unknown) => fail(error instanceof NonceUnavailable ? "nonceUnavailable" : "googleUnavailable"),
    );
    return () => {
      cancelled = true;
      stopWatching();
    };
  }, [googleClientId, loadGoogle, locale, send, googleLoad, clearGoogleButton]);

  const googleReady = readyLoad === googleLoad;

  /**
   * Every refused sign-in (not on the allow list, and also a bad or stale token: the server answers them
   * all alike, spec §2.3) shows "coming soon" in place of the sign-in actions, not an error (INV-0).
   */
  const comingSoon = failure === "denied";
  // The view replaces the control that was used, so focus moves to the heading that changed with it,
  // both ways (not on the first render).
  const shownComingSoon = useRef(false);
  useEffect(() => {
    if (shownComingSoon.current === comingSoon) return;
    shownComingSoon.current = comingSoon;
    heading.current?.focus();
  }, [comingSoon]);

  const signInAgain = () => {
    setFailure(null);
    // Google's button is set up again while it is visible (it was set up behind the view).
    if (googleClientId) setGoogleLoad((n) => n + 1);
  };

  const retry = () => {
    const current = failure;
    setFailure(null);
    if (current === "googleUnavailable" || current === "nonceUnavailable") setGoogleLoad((n) => n + 1);
    else if (current === "network" && lastAttempt) void send(lastAttempt);
    // rate limited: clearing the message is the retry; the Google button (already set up again with a
    // new nonce) stays to pick an account again.
  };

  return (
    <section className="login-card" aria-labelledby="login-title">
      <p className="login-brand">
        <Logo size={32} badge={<BetaLabel />} />
      </p>
      {comingSoon ? null : <p className="login-eyebrow">{t("eyebrow")}</p>}
      <h1 id="login-title" className="login-headline" ref={heading} tabIndex={-1}>
        {comingSoon ? t("comingSoonTitle") : t("headline")}
      </h1>

      {comingSoon ? (
        <div className="login-coming-soon">
          {/* The second phrase moves to its own line whole rather than breaking inside (UI-10; ja tags it, en has no tag). */}
          <p>{t.rich("comingSoonBody", { phrase: (chunks) => <span className="login-coming-soon__phrase">{chunks}</span> })}</p>
          <Button variant="secondary" onClick={signInAgain}>
            {t("otherAccount")}
          </Button>
        </div>
      ) : null}

      {reason === "deleted" && !failure ? (
        <p className="login-notice" role="status">
          {tDeletion("completed")}
        </p>
      ) : null}

      {reason === "expired" && !failure ? (
        <p className="login-notice" role="status">
          {t("expired")}
        </p>
      ) : null}

      <div className="login-actions" hidden={comingSoon}>
        {googleClientId ? (
          <div
            className="login-google"
            role="group"
            aria-label={t("googleLabel")}
            aria-busy={!googleReady && !failure ? true : undefined}
            hidden={failure === "googleUnavailable" || failure === "nonceUnavailable"}
          >
            {!googleReady && !failure ? <span className="login-google__loading">{t("googleLoading")}</span> : null}
            {/* GIS owns this node's children; React never renders into it. */}
            <div ref={host} className="login-google__button" />
          </div>
        ) : null}
        {devLogin ? (
          <div className="login-dev">
            <Button variant="secondary" block busy={busy} onClick={() => void send({ kind: "dev" })}>
              {t("devLogin")}
            </Button>
            <p className="login-dev__hint">{t("devLoginHint")}</p>
          </div>
        ) : null}
      </div>

      {busy ? (
        <p className="login-status" role="status">
          {t("signingIn")}
        </p>
      ) : null}

      {!googleClientId && !devLogin ? (
        <p className="login-error" role="alert">
          {t("notConfigured")}
        </p>
      ) : null}

      {failure && !comingSoon ? (
        <div className="login-error" role="alert">
          <p>{t(failure === "nonceUnavailable" ? "network" : failure)}</p>
          <Button variant="secondary" onClick={retry}>
            {t("retry")}
          </Button>
        </div>
      ) : null}

      {comingSoon ? null : <p className="login-privacy">{t("privacy")}</p>}

      {/* Readable before signing in, in every view of the card (spec 15, INV-4). */}
      <PolicyLinks />
    </section>
  );
}
