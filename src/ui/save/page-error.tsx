"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "../button";

import "./save.css";

export type PageErrorKind = "not_found" | "forbidden" | "unsupported_media_type" | "bad_request" | "conflict" | "already_saved";

export type PageErrorProps = {
  /** Picks the default explanation. */
  kind?: PageErrorKind;
  title?: ReactNode;
  description?: ReactNode;
  /** Shown as a discard button: the change cannot be saved as it is. */
  onDismiss?: () => void;
  dismissLabel?: ReactNode;
};

/**
 * An error about the page or the request as a whole, shown at the top of the
 * screen. Kept visually and structurally apart from field errors, which sit
 * under their input (`TextField` `error`, spec 13).
 */
export function PageError({ kind = "bad_request", title, description, onDismiss, dismissLabel }: PageErrorProps) {
  const t = useTranslations("save");
  return (
    <div className="ui-page-error" role="alert">
      <h2 className="ui-page-error__title">{title ?? t("pageError.title")}</h2>
      <p className="ui-page-error__description">{description ?? t(`pageError.${kind}`)}</p>
      {onDismiss ? (
        <div>
          <Button variant="secondary" onClick={onDismiss}>
            {dismissLabel ?? t("discard")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
