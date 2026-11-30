"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { AnchorHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from "react";

import type { SaveState } from "@/client/save-state";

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

export type BadgeTone = "own" | "accent" | "archived";

export type BadgeProps = HTMLAttributes<HTMLSpanElement> & {
  /** `own` in body text, `accent` in the area accent (added, live, current), `archived` in the state gold. */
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
  /** Muted text without the box and the gold rule (a short hint under a control). */
  plain?: boolean;
  ref?: Ref<HTMLDivElement>;
};

/** A short standing note on a surface: a gold rule at the start, muted body text, an optional strong title. */
export function Notice({ title, plain = false, className, children, ...rest }: NoticeProps) {
  return (
    <div {...rest} className={["ui-notice", plain && "ui-notice--plain", className].filter(Boolean).join(" ")}>
      {title ? <p className="ui-notice__title">{title}</p> : null}
      <div className="ui-notice__body">{children}</div>
    </div>
  );
}

export type FloatingActionProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  children: ReactNode;
};

/**
 * A screen's primary create action: a primary button-shaped link in the page
 * header from 1024px, floating above the bottom navigation on a phone (thumb
 * reach, B-010U). The page keeps room below its last row while one is shown.
 */
export function FloatingAction({ href, className, ...rest }: FloatingActionProps) {
  return <Link {...rest} href={href} className={["ui-button ui-button--primary ui-floating-action", className].filter(Boolean).join(" ")} />;
}

export type FormSubmitBarProps = HTMLAttributes<HTMLDivElement> & {
  /** The form's save state; anything but idle adds a one-line state next to the button on a phone. */
  state: SaveState;
  /** The submit button (inline, with `busy` while saving). */
  children: ReactNode;
};

/**
 * The submit row of a form: inline on a PC, sticky above the bottom
 * navigation on a phone with only the button and a one-line state (the
 * announced state with its reason, retry and discard stays in the form), and
 * the page scrolls focused controls clear of it (WCAG 2.4.11).
 */
export function FormSubmitBar({ state, className, children, ...rest }: FormSubmitBarProps) {
  const t = useTranslations("save");
  return (
    <div {...rest} className={["ui-submit-bar", className].filter(Boolean).join(" ")}>
      {children}
      {state === "idle" ? null : (
        <span className="ui-submit-bar__state" aria-hidden="true" data-state={state}>
          {t(`state.${state}`)}
        </span>
      )}
    </div>
  );
}
