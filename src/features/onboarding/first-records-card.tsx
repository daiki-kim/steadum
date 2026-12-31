"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import type { FirstRecords, LogFocus } from "@/shared/onboarding";
import { Button, Card, PulseLine } from "@/ui";

import { fetchFirstRecords, firstRecordKinds, firstRecordsKey } from "./first-records-query";
import { useOnboardingHints } from "./onboarding-gate";

import "./first-records.css";

export { firstRecordKinds };

export type FirstRecordsCardProps = {
  focus: LogFocus | null;
  records: FirstRecords;
  /**
   * Whether the card's mount read has settled. The state the card has once it has is its start: a completion
   * that read brings is a re-fetch and shows at rest; only a completion after it (the user's own record, made
   * from Today) plays E5.
   */
  settled: boolean;
  /**
   * The records shown may be out of date and a read is under way (a record of the user's own landed while Today
   * was not shown): the rows show their areas but no state, the count's place shows the shared spinner, and the
   * card keeps the height the answer can need (the complete state's only when every other row is already done),
   * so the answer fills it in place instead of first saying 未記録.
   */
  pending?: boolean;
  onDismiss: () => void;
};

/**
 * Today's 最初の記録 card (spec 4.5, ONB-7): one flat row per area the focus names, each saying
 * whether a first record exists (the words carry the state; the ✓ and the accent repeat it), and the count.
 * Once every row is done: the Pulse line, the complete phrase in a polite live region (mounted empty before, so
 * it is announced) and 閉じる, the card's only button. The rows are state only: the next actions are Today's
 * own pair (FIX-27).
 *
 * E5 (DESIGN.md Motion > Moments, first-records-complete) plays when the card becomes complete while mounted,
 * after its mount read; a card that mounts complete, or whose mount read completes it, shows the line drawn.
 */
export function FirstRecordsCard({ focus, records, settled, pending = false, onDismiss }: FirstRecordsCardProps) {
  const t = useTranslations("onboarding");
  const nav = useTranslations("nav");
  const today = useTranslations("today.meals");
  const kinds = firstRecordKinds(focus);
  const done = kinds.filter((kind) => records[kind]).length;
  const complete = done === kinds.length;
  const [start, setStart] = useState<boolean | null>(settled ? complete : null);
  if (start === null && settled) setStart(complete);
  const play = start === false && complete;
  const shown = !pending && complete;
  // The answer can complete the card only if every other row is already done: only then is the complete state's
  // room kept (an answer that leaves a row undone keeps the card's present height).
  const couldComplete = kinds.length - done <= 1;
  const dismiss = (
    <Button variant="secondary" aria-label={t("firstRecords.dismissLabel")} onClick={onDismiss}>
      {t("hint.dismiss")}
    </Button>
  );
  return (
    <Card title={t("firstRecords.title")} region className="onb-first" data-testid="first-records" aria-busy={pending || undefined} data-pending={pending ? "" : undefined}>
      <span className="onb-first__count">
        {pending ? <span className="ui-loading__spinner" aria-hidden="true" /> : t("firstRecords.count", { done, total: kinds.length })}
      </span>
      <ul className="onb-first__areas">
        {kinds.map((kind) => (
          <li key={kind} className={kind === "meals" ? "onb-first__area ui-area--meal" : "onb-first__area"} data-kind={kind} data-done={!pending && records[kind] ? "" : undefined}>
            <span className="onb-first__mark" aria-hidden="true">
              {pending ? null : records[kind] ? "✓" : "–"}
            </span>
            <span className="onb-first__label">{kind === "workouts" ? nav("workouts") : nav("meals")}</span>
            <span className="onb-first__state">{pending ? null : records[kind] ? t("firstRecords.logged") : today("notLogged")}</span>
          </li>
        ))}
      </ul>
      <div className="onb-first__complete" role="status">
        {shown ? (
          <>
            <PulseLine play={play} />
            <p>{t("firstRecords.complete")}</p>
          </>
        ) : null}
      </div>
      {shown ? <div className="onb-first__actions">{dismiss}</div> : null}
      {pending && couldComplete ? (
        // The complete state's room, drawn by the same parts but unseen, unread and out of the tab order.
        <div className="onb-first__reserve" aria-hidden="true" inert>
          <div className="onb-first__complete">
            <PulseLine />
            <p>{t("firstRecords.complete")}</p>
          </div>
          <div className="onb-first__actions">{dismiss}</div>
        </div>
      ) : null}
    </Card>
  );
}

const NONE: FirstRecords = { workouts: false, meals: false };

/**
 * The card with its data: the pair the frame keeps (`useFollowFirstRecords`), read again when the card mounts (a
 * record made on another device since the page load) and whenever one of the user's own record changes lands
 * (that re-read is the frame's). If the card mounts while the pair is out of date and a read is under way, it
 * waits for the answer in its pending form rather than showing what may be wrong; a read that fails or waits for
 * the connection shows the last known pair. Whether the card shows at all is the frame's decision (`AreaHint`).
 */
export function TodayFirstRecords({ onDismiss }: { onDismiss: () => void }) {
  const { focus, firstRecords, round } = useOnboardingHints();
  const query = useQuery({
    queryKey: firstRecordsKey(round),
    queryFn: fetchFirstRecords,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
  });
  const [waiting, setWaiting] = useState(query.isStale);
  if (waiting && (!query.isStale || query.isFetchedAfterMount || query.fetchStatus === "paused")) setWaiting(false);
  const records = query.data ?? firstRecords ?? NONE;
  return <FirstRecordsCard focus={focus} records={records} settled={query.isFetchedAfterMount && !waiting} pending={waiting} onDismiss={onDismiss} />;
}
