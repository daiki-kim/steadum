"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { AnchorHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from "react";

import type { SaveState } from "@/client/save-state";

import { Button, type ButtonProps } from "./button";
import { useChangedSinceMount } from "./motion";
import { SAVE_GLYPHS, SaveStatus, type SaveStatusProps } from "./save/save-status";

/*
 * UI-3: small parts every list, detail and edit screen shares. Each renders
 * one element with no outer margin of its own beyond what DESIGN.md asks, so
 * a page frame can place it in a slot.
 */

export type BackLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  /** 「{page title}へ戻る」 / "Back to {title}" (UI-3). */
  children: ReactNode;
};

/** The way back to the page above: a hidden ← and body text with a grey underline (DESIGN.md Links, UX-9). */
export function BackLink({ href, children, className, ...rest }: BackLinkProps) {
  return (
    <Link {...rest} href={href} className={["ui-back-link", className].filter(Boolean).join(" ")}>
      <span aria-hidden="true">←</span>
      <span className="ui-back-link__text">{children}</span>
    </Link>
  );
}

export type BadgeTone = "own" | "accent" | "archived" | "outline";

export type BadgeProps = HTMLAttributes<HTMLSpanElement> & {
  /**
   * `own` in body text, `accent` in the area accent (added, live, current, achieved), `archived` in
   * the state gold, `outline` a muted outlined pill in sentence case (a marker beside content, such as the
   * intro's 見本 / Sample: ONB-4).
   */
  tone?: BadgeTone;
};

/** A small status chip in words, so kind and state never rest on color (spec 14). Group several in `.ui-badges`. */
export function Badge({ tone, className, ...rest }: BadgeProps) {
  return <span {...rest} className={["ui-badge", tone && `ui-badge--${tone}`, className].filter(Boolean).join(" ")} />;
}

export type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  label: ReactNode;
};

/** A checkbox whose whole label is the tap target (at least var(--tap-target) tall). */
export function Checkbox({ label, className, ...rest }: CheckboxProps) {
  return (
    <label className={["ui-checkbox", className].filter(Boolean).join(" ")}>
      <input {...rest} type="checkbox" className="ui-checkbox__input" />
      <span>{label}</span>
    </label>
  );
}

export type NoticeProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  title?: ReactNode;
  /** Muted text without the box and the rule (a short hint under a control). */
  plain?: boolean;
  /**
   * `alert`: the rule and a faint tint in the error colour (an action was refused and needs the user).
   * `help`: a quiet neutral rule (help, not a state), and the action at the end of the text's row (a one-line tip with its Dismiss).
   */
  tone?: "alert" | "help";
  /** The way out under the text (a button or two), stacked at the start; at the row's end with `tone="help"`. */
  action?: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

/**
 * A short standing note on a surface: a gold rule at the start, muted body
 * text (paragraphs stack), an optional strong title and an optional action
 * row under the text.
 */
export function Notice({ title, plain = false, tone, action, className, children, ...rest }: NoticeProps) {
  return (
    <div {...rest} className={["ui-notice", plain && "ui-notice--plain", tone && `ui-notice--${tone}`, className].filter(Boolean).join(" ")}>
      {title ? <p className="ui-notice__title">{title}</p> : null}
      <div className="ui-notice__body">{children}</div>
      {action ? <div className="ui-notice__action">{action}</div> : null}
    </div>
  );
}

export type FloatingActionProps =
  | (Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string; children: ReactNode })
  | (Omit<ButtonProps, "variant" | "block"> & { href?: undefined; children: ReactNode });

/**
 * A screen's one primary action (create, start, resume): a primary button —
 * a link with `href`, a button otherwise — placed in the page from 1024px,
 * floating above the bottom navigation on a phone (thumb reach, B-010U). The
 * page keeps room below its last row while one is shown.
 */
export function FloatingAction(props: FloatingActionProps) {
  const classes = (extra?: string) => ["ui-floating-action", extra].filter(Boolean).join(" ");
  if (props.href !== undefined) {
    const { href, className, ...rest } = props;
    return <Link {...rest} href={href} className={`ui-button ui-button--primary ${classes(className)}`} />;
  }
  const { className, ...rest } = props;
  return <Button {...rest} variant="primary" className={classes(className)} />;
}

export type ActionBarProps = HTMLAttributes<HTMLDivElement>;

/**
 * A screen's bar of current-task actions over a page that scrolls under it (the live session's add
 * and finish): sticky at the bottom at every width, above the bottom navigation on a phone, on the bar
 * layer (DESIGN.md Layers). It holds only buttons and one `ActionBarState` line; details stay in the page.
 */
export function ActionBar({ className, ...rest }: ActionBarProps) {
  return <div {...rest} className={["ui-action-bar", className].filter(Boolean).join(" ")} />;
}

export type ActionBarStateProps = HTMLAttributes<HTMLSpanElement> & {
  /** The save state it reports; a failure is drawn in the error colour (with its words). */
  state?: SaveState;
};

/** The one-line state of an ActionBar: it takes the room between the buttons and ends in an ellipsis. */
export function ActionBarState({ state, className, ...rest }: ActionBarStateProps) {
  return <span {...rest} className={["ui-action-bar__state", className].filter(Boolean).join(" ")} data-state={state} />;
}

export type FormSubmitBarProps = HTMLAttributes<HTMLDivElement> & {
  /** The form's save (its `SaveStatus` props): drawn once, by the rule below. */
  status: Omit<SaveStatusProps, "className">;
  /** The submit button (inline, with `busy` while saving). */
  children: ReactNode;
};

/**
 * The submit row of a form with its save state, which is drawn once (FIX-32):
 *
 * - From 1024px the bar is inline and the form's status line right above it
 *   draws the state with its mark, reason, retry and discard.
 * - Below 1024px the bar is sticky above the bottom navigation with only the
 *   button and the state's mark and phrase; the status line above keeps the
 *   reason and the retry or discard, its phrase announced but not drawn again.
 *
 * Either way the status line is the one live region (the bar's copy is hidden
 * from assistive tech), and the page scrolls focused controls clear of the bar
 * (WCAG 2.4.11).
 */
export function FormSubmitBar({ status, className, children, ...rest }: FormSubmitBarProps) {
  const t = useTranslations("save");
  const { state, message } = status;
  // Saving and saved fade in once the state changed after the form opened (DESIGN.md Motion, M6).
  const changed = useChangedSinceMount(state);
  return (
    <>
      <SaveStatus {...status} className="ui-submit-status" />
      <div {...rest} className={["ui-submit-bar", className].filter(Boolean).join(" ")}>
        {children}
        {state === "idle" ? null : (
          <span key={state} className="ui-submit-bar__state" aria-hidden="true" data-state={state} data-changed={changed ? "" : undefined}>
            <span className="ui-save-status__glyph">{SAVE_GLYPHS[state]}</span>
            <span className="ui-submit-bar__text">{message ?? t(`state.${state}`)}</span>
          </span>
        )}
      </div>
    </>
  );
}
