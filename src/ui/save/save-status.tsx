"use client";

import { useTranslations } from "next-intl";
import { Fragment } from "react";

import type { SaveState } from "@/client/save-state";

import { useChangedSinceMount } from "../motion";

import "./save.css";

/**
 * Why a change is unsent; picks the explanation under the state text.
 * `stale`: first sent so long ago that the server may have forgotten its key,
 * so the retry button asks the user to check first.
 */
export type SaveFailureReason = "network" | "server" | "unauthenticated" | "refused" | "stale";

export type SaveStatusProps = {
  state: SaveState;
  /** Name of the field or record, for the accessible names of the actions. */
  label: string;
  reason?: SaveFailureReason;
  /** Shown on a retryable network error. */
  onRetry?: () => void;
  /** Shown on a refused change, which retrying cannot fix. */
  onDiscard?: () => void;
  /**
   * The outcome in the caller's own words, for an action that is not a save
   * (a revoke, a create, a copy): replaces the state's text, whose fixed
   * phrases ("saved", "your input is kept") would not be true of it.
   */
  message?: string;
  /** The line under the state, in the caller's own words; replaces the reason's. Shown in any state but idle. */
  detail?: string;
  className?: string;
};

// Each state also has a glyph, so meaning never rests on color (spec 14): the symbols DESIGN.md names (✓, !).
export const SAVE_GLYPHS: Record<SaveState, string> = {
  idle: "",
  editing: "•",
  saving: "…",
  saved: "✓",
  validationError: "!",
  networkError: "!",
  retrying: "↻",
  conflict: "⇄",
  confirming: "?",
};

/**
 * The save state of one field or record, placed next to its input. A
 * persistent polite live region: it stays mounted (empty while idle) so each
 * new state is announced. The text always names the state; color only
 * reinforces it. Saving and saved fade in once the state changed after it
 * mounted (`data-changed`, DESIGN.md Motion); failures appear at once.
 */
export function SaveStatus({ state, label, reason, onRetry, onDiscard, message, detail, className }: SaveStatusProps) {
  const t = useTranslations("save");
  const refused = reason === "refused";
  const changed = useChangedSinceMount(state);
  return (
    <div
      className={["ui-save-status", `ui-save-status--${state}`, className].filter(Boolean).join(" ")}
      role="status"
      aria-live="polite"
      data-state={state}
      data-changed={changed ? "" : undefined}
    >
      {state === "idle" ? null : (
        // Keyed by state: each state's glyph and text are new elements, so their fade runs again.
        <Fragment key={state}>
          {/* The mark and its phrase stay on one line together; only the reason and the action wrap (FIX-26). */}
          <span className="ui-save-status__line">
            <span className="ui-save-status__glyph" aria-hidden="true">
              {SAVE_GLYPHS[state]}
            </span>
            <span className="ui-save-status__text">{message ?? t(`state.${state}`)}</span>
          </span>
          {/* A save waiting for the connection: its fixed phrase (no connection, input kept) and Retry say it all (FIX-26);
              an action in its own words still says why it failed. */}
          {detail !== undefined ? (
            <span className="ui-save-status__reason">{detail}</span>
          ) : state === "networkError" && reason && !(reason === "network" && message === undefined) ? (
            <span className="ui-save-status__reason">{t(`reason.${reason}`)}</span>
          ) : null}
          {state === "networkError" && !refused && onRetry ? (
            <button
              type="button"
              className="ui-save-status__action"
              aria-label={reason === "stale" ? t("retryStaleField", { field: label }) : t("retryField", { field: label })}
              onClick={onRetry}
            >
              {reason === "stale" ? t("retryStale") : t("retry")}
            </button>
          ) : null}
          {state === "networkError" && refused && onDiscard ? (
            <button type="button" className="ui-save-status__action" aria-label={t("discardField", { field: label })} onClick={onDiscard}>
              {t("discard")}
            </button>
          ) : null}
        </Fragment>
      )}
    </div>
  );
}
