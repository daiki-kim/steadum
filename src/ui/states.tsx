"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "./button";

/** The one next step of an empty state: a link or a button, always drawn outlined (FIX-27). */
export type EmptyStateAction = { label: ReactNode; href: string; onClick?: never } | { label: ReactNode; onClick: () => void; href?: never };

export type EmptyStateProps = {
  title: ReactNode;
  /**
   * A line only where it changes what to do (the not-found body, a search hint
   * for one kind of query, a narrower period). Never a standing explanation.
   */
  description?: ReactNode;
  /**
   * At most one, outlined, and never a copy of the screen's primary action
   * (that one is already on screen): the empty state is not a second way to
   * the same place (FIX-27).
   */
  action?: EmptyStateAction;
  headingLevel?: 2 | 3 | 4 | 5;
};

/**
 * Nothing to show yet (spec 13). One pattern everywhere (FIX-27): an unboxed
 * heading, at the level below where it sits, and at most one outlined action;
 * inside a card it is part of the card's content, never a card in a card.
 */
export function EmptyState({ title, description, action, headingLevel = 2 }: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="ui-empty">
      <Heading className="ui-empty__title">{title}</Heading>
      {description ? <p className="ui-empty__description">{description}</p> : null}
      {action ? (
        <div className="ui-empty__action">
          {action.href !== undefined ? (
            <Link className="ui-button ui-button--secondary" href={action.href}>
              {action.label}
            </Link>
          ) : (
            <Button variant="secondary" onClick={action.onClick}>
              {action.label}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

export type NotFoundProps = {
  /** 「{thing}が見つかりません」 / "{Thing} not found". */
  title: ReactNode;
  /** The list the missing item belongs to. */
  backHref: string;
  backLabel: ReactNode;
  headingLevel?: 2 | 3 | 4;
};

/**
 * A detail screen whose item does not exist (deleted, unknown or someone
 * else's: the same 404). One body for every screen (UI-2) and a way back to
 * the list.
 */
export function NotFound({ title, backHref, backLabel, headingLevel }: NotFoundProps) {
  const t = useTranslations("notFound");
  return (
<EmptyState title={title} description={t("resourceBody")} headingLevel={headingLevel} action={{ label: backLabel, href: backHref }} />
  );
}

/** A polite busy status with visible text, not a spinner alone. */
export function Loading({ label }: { label?: ReactNode }) {
  const t = useTranslations("ui");
  return (
    <div className="ui-loading" role="status" aria-busy="true">
      <span className="ui-loading__spinner" aria-hidden="true" />
      <span>{label ?? t("loading")}</span>
    </div>
  );
}

export type UnavailableProps = {
  title?: ReactNode;
  description?: ReactNode;
  /** Shown as a retry button when given. */
  onRetry?: () => void;
  retryLabel?: ReactNode;
  /** Level of its title: one below the card, group or subtitle it sits in (default 2, a page-level read). */
  headingLevel?: 2 | 3 | 4 | 5;
};

/** A read surface that could not be loaded; a page-level error distinct from field errors (spec 13). */
export function Unavailable({ title, description, onRetry, retryLabel, headingLevel = 2 }: UnavailableProps) {
  const t = useTranslations("ui");
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="ui-unavailable" role="alert">
      <Heading className="ui-unavailable__title">{title ?? t("unavailableTitle")}</Heading>
      <p className="ui-unavailable__description">{description ?? t("unavailableBody")}</p>
      {onRetry ? (
        <div className="ui-unavailable__action">
          <Button variant="secondary" onClick={onRetry}>
            {retryLabel ?? t("retry")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
