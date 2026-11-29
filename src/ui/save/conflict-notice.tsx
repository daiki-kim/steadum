"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Button } from "../button";

import "./save.css";

export type ConflictNoticeProps = {
  label: string;
  /** The value the server holds now (409 `error.current`), formatted for display. */
  latest: ReactNode;
  /** The user's unsent input. */
  mine: ReactNode;
  onUseLatest: () => void;
  /** Overwrite with mine. Left out when there is nothing to resend (the user can only take the latest). */
  onKeepMine?: () => void;
};

/** A stale-version conflict: both values side by side and an explicit choice (spec 13). */
export function ConflictNotice({ label, latest, mine, onUseLatest, onKeepMine }: ConflictNoticeProps) {
  const t = useTranslations("save.conflict");
  const titleId = useId();
  return (
    <div className="ui-conflict" role="group" aria-labelledby={titleId}>
      <p className="ui-conflict__title" id={titleId}>
        {t("title", { field: label })}
      </p>
      <dl className="ui-conflict__values">
        <div>
          <dt>{t("latest")}</dt>
          <dd>{latest}</dd>
        </div>
        <div>
          <dt>{t("mine")}</dt>
          <dd>{mine}</dd>
        </div>
      </dl>
      <div className="ui-conflict__actions">
        <Button variant="secondary" onClick={onUseLatest}>
          {t("useLatest")}
        </Button>
        {onKeepMine ? <Button onClick={onKeepMine}>{t("keepMine")}</Button> : null}
      </div>
    </div>
  );
}
