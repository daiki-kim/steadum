"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { apiFetch } from "@/client/api";
import { useQueueSuccess } from "@/client/use-queue-success";
import type { FirstRecords, LogFocus, OnboardingView } from "@/shared/onboarding";
import { Button, Card, PulseLine } from "@/ui";

import { useOnboardingHints } from "./onboarding-gate";

import "./first-records.css";

/** `GET /api/v1/onboarding`: the caller's onboarding view, read again by Today's card. */
export const ONBOARDING_PATH = "/api/v1/onboarding";

type Kind = keyof FirstRecords;

/** The rows a focus asks for (final.md §1 Today): one for Workouts or Meals, both (workout first) for Both or unanswered. */
export function firstRecordKinds(focus: LogFocus | null): Kind[] {
  if (focus === "workouts") return ["workouts"];
  if (focus === "meals") return ["meals"];
  return ["workouts", "meals"];
}

export type FirstRecordsCardProps = {
  focus: LogFocus | null;
  records: FirstRecords;
  /**
   * Whether the card's mount read has settled. The state the card has once it has is its start: a completion
   * that read brings is a re-fetch and shows at rest; only a completion after it (the user's own record, made
   * from Today) plays E5.
   */
  settled: boolean;
  onDismiss: () => void;
};

/**
 * Today's 最初の記録 card (spec 4.5, final.md §1 Today): one flat row per area the focus names, each saying
 * whether a first record exists (the words carry the state; the ✓ and the accent repeat it), and the count.
 * Once every row is done: the Pulse line, the complete phrase in a polite live region (mounted empty before, so
 * it is announced) and 閉じる, the card's only button. The rows are state only: the next actions are Today's
 * own pair (FIX-27).
 *
 * E5 (DESIGN.md Motion > Moments, first-records-complete) plays when the card becomes complete while mounted,
 * after its mount read; a card that mounts complete, or whose mount read completes it, shows the line drawn.
 */
export function FirstRecordsCard({ focus, records, settled, onDismiss }: FirstRecordsCardProps) {
  const t = useTranslations("onboarding");
  const nav = useTranslations("nav");
  const today = useTranslations("today.meals");
  const kinds = firstRecordKinds(focus);
  const done = kinds.filter((kind) => records[kind]).length;
  const complete = done === kinds.length;
  const [start, setStart] = useState<boolean | null>(settled ? complete : null);
  if (start === null && settled) setStart(complete);
  const play = start === false && complete;
  return (
    <Card title={t("firstRecords.title")} region className="onb-first" data-testid="first-records">
      <span className="onb-first__count">
        {t("firstRecords.count", { done, total: kinds.length })}
      </span>
      <ul className="onb-first__areas">
        {kinds.map((kind) => (
          <li key={kind} className={kind === "meals" ? "onb-first__area ui-area--meal" : "onb-first__area"} data-kind={kind} data-done={records[kind] ? "" : undefined}>
            <span className="onb-first__mark" aria-hidden="true">
              {records[kind] ? "✓" : "–"}
            </span>
            <span className="onb-first__label">{kind === "workouts" ? nav("workouts") : nav("meals")}</span>
            <span className="onb-first__state">{records[kind] ? t("firstRecords.logged") : today("notLogged")}</span>
          </li>
        ))}
      </ul>
      <div className="onb-first__complete" role="status">
        {complete ? (
          <>
            <PulseLine play={play} />
            <p>{t("firstRecords.complete")}</p>
          </>
        ) : null}
      </div>
      {complete ? (
        <div className="onb-first__actions">
          <Button variant="secondary" aria-label={t("firstRecords.dismissLabel")} onClick={onDismiss}>
            {t("hint.dismiss")}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

const NONE: FirstRecords = { workouts: false, meals: false };

async function fetchFirstRecords(): Promise<FirstRecords | null> {
  return (await apiFetch<OnboardingView>({ method: "GET", path: ONBOARDING_PATH })).data.firstRecords;
}

/**
 * The card with its data: the frame's view first (read on the page load), then the onboarding view read again
 * on every mount (a record made on another screen or device since the load shows at once) and after each change
 * the user's queue lands while Today is shown (a menu added from Today's dialog), never on focus or reconnect.
 * A read that fails keeps what is shown. Whether the card shows at all is the frame's decision (`AreaHint`).
 */
export function TodayFirstRecords({ onDismiss }: { onDismiss: () => void }) {
  const { focus, firstRecords, round } = useOnboardingHints();
  const query = useQuery({
    queryKey: ["onboarding", "first-records", round],
    queryFn: fetchFirstRecords,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    staleTime: Infinity,
  });
  useQueueSuccess(() => {
    void query.refetch();
  });
  const records = query.data ?? firstRecords ?? NONE;
  return <FirstRecordsCard focus={focus} records={records} settled={query.isFetchedAfterMount} onDismiss={onDismiss} />;
}
