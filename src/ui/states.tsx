"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "./button";

export type EmptyStateProps = {
  title: ReactNode;
  /** What to do next (spec 13: an empty state says what to do). */
  description?: ReactNode;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
};

export function EmptyState({ title, description, action, headingLevel = 2 }: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="ui-empty">
      <Heading className="ui-empty__title">{title}</Heading>
      {description ? <p className="ui-empty__description">{description}</p> : null}
      {action ? <div className="ui-empty__action">{action}</div> : null}
    </div>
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
};

/** A read surface that could not be loaded; a page-level error distinct from field errors (spec 13). */
export function Unavailable({ title, description, onRetry, retryLabel }: UnavailableProps) {
  const t = useTranslations("ui");
  return (
    <div className="ui-unavailable" role="alert">
      <h2 className="ui-unavailable__title">{title ?? t("unavailableTitle")}</h2>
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
