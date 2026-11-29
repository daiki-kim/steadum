"use client";

import Link from "next/link";
import { useId } from "react";
import { useTranslations } from "next-intl";

import type { SaveState } from "@/client/save-state";

import "./save.css";

/**
 * What an unsent change is waiting for:
 * - `network`: the connection; it is resent automatically
 * - `stale`: first sent so long ago that it is only resent after the user checks it
 * - `refused`: the server refused it (record gone, earlier input already saved...)
 * - `choice`: a decision on its screen (conflict, field error)
 */
export type UnsentAttention = "network" | "stale" | "refused" | "choice";

export type UnsentItem = {
  slot: string;
  label: string;
  state: SaveState;
  /** Defaults to `network` for network errors / retries and `choice` otherwise. */
  attention?: UnsentAttention;
  /** The screen the change was made on; linked unless it only waits for the network. */
  href?: string;
};

const attentionOf = (item: UnsentItem): UnsentAttention =>
  item.attention ?? (item.state === "networkError" || item.state === "retrying" ? "network" : "choice");

export type UnsentChangesProps = {
  items: readonly UnsentItem[];
  onRetryAll: () => void;
};

/**
 * The app-wide "unsent changes" notice (spec 5.2): rendered by the shell on
 * every screen while the queue holds anything the server has not
 * acknowledged. Renders nothing when everything is sent.
 */
export function UnsentChanges({ items, onRetryAll }: UnsentChangesProps) {
  const t = useTranslations("save");
  const titleId = useId();
  if (items.length === 0) return null;
  const describe = (item: UnsentItem) => {
    const attention = attentionOf(item);
    return attention === "network" ? t(`state.${item.state}`) : t(`unsent.attention.${attention}`);
  };
  // "Retry all" resends only what waits for the network; the rest needs the user on its screen.
  const retryable = items.some((item) => attentionOf(item) === "network" && item.state === "networkError");
  const needsChoice = items.some((item) => attentionOf(item) !== "network");
  return (
    <section className="ui-unsent" aria-labelledby={titleId}>
      <div className="ui-unsent__head">
        <span className="ui-unsent__glyph" aria-hidden="true">
          ⚠
        </span>
        <h2 className="ui-unsent__title" id={titleId}>
          {t("unsent.title", { count: items.length })}
        </h2>
      </div>
      {/* One sentence: what happens to the input, and where the rest waits when some can't be resent. */}
      <p className="ui-unsent__body">{needsChoice ? t("unsent.needsChoice") : t("unsent.autoResend")}</p>
      <ul className="ui-unsent__list" aria-label={t("unsent.listLabel")}>
        {items.map((item) => (
          <li key={item.slot} data-slot={item.slot}>
            <span className="ui-unsent__name">{item.label}</span>
            <span className="ui-unsent__state">{describe(item)}</span>
            {attentionOf(item) !== "network" && item.href ? (
              <Link className="ui-unsent__link" href={item.href}>
                {t("unsent.open", { field: item.label })}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
      {retryable ? (
        <button type="button" className="ui-unsent__action" onClick={onRetryAll}>
          {t("unsent.retryAll")}
        </button>
      ) : null}
    </section>
  );
}
