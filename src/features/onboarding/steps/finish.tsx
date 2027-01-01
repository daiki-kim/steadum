"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";

import { useOwnerToday } from "@/client/use-owner-today";
import type { ContributionLevel } from "@/shared/contributions";
import type { LogFocus } from "@/shared/onboarding";
import { Badge, Button, ContributionGrid } from "@/ui";

import { mapArea, useMapTitle } from "./maps";

/** The sample map's levels: a fixed spread over the past days (from the date alone, so every render agrees); today is empty. */
export function sampleLevel(date: string, today: string): ContributionLevel {
  if (date >= today) return 0;
  let hash = 0;
  for (const char of date) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003;
  const LEVELS: readonly ContributionLevel[] = [0, 0, 0, 1, 1, 2, 2, 2, 3, 4];
  return LEVELS[hash % LEVELS.length]!;
}

export type FinishAction = "start" | "meals" | "later";

/**
 * Step 5 (spec 4.5): a sample 継続マップ in the focus area's accent, and the first record. The focus area's
 * action is filled (Both and unanswered: the workout one), the other outlined in its own accent, and Log later
 * a ghost below them; the bar holds only Back. `play` (Next to this step, Moments E2) cascades the map in and
 * draws the Pulse line under it.
 */
export function FinishStep({ today, focus, play, onAction }: { today: string; focus: LogFocus | null; play: boolean; onAction: (action: FinishAction) => void }) {
  const t = useTranslations("onboarding.flow");
  const tTry = useTranslations("onboardingTry");
  const start = useTranslations("workouts.start");
  const day = useTranslations("today");
  const title = useMapTitle();
  const ownerToday = useOwnerToday(today);
  const group = useId();
  const kind = focus === "meals" ? "meals" : "workouts";
  const startButton = (first: boolean) => (
    <Button key="start" variant={first ? "primary" : "secondary"} className={first ? "ui-area--workout" : "onb-finish__alt ui-area--workout"} onClick={() => onAction("start")}>
      {start("empty")}
    </Button>
  );
  const mealButton = (first: boolean) => (
    <Button key="meals" variant={first ? "primary" : "secondary"} className={first ? "ui-area--meal" : "onb-finish__alt ui-area--meal"} onClick={() => onAction("meals")}>
      {day("actions.recordMeal")}
    </Button>
  );
  return (
    <>
      <div className="onb-controls onb-finish" role="group" aria-labelledby={group}>
        <p className="onb-label" id={group}>
          {t("finish.group")}
        </p>
        {kind === "meals" ? [mealButton(true), startButton(false)] : [startButton(true), mealButton(false)]}
        <Button variant="ghost" className="onb-finish__later" onClick={() => onAction("later")}>
          {t("finish.later")}
        </Button>
      </div>
      <div className="onb-preview">
        <div className={`onb-map ${mapArea(kind)}`} data-kind={kind}>
          <div className="onb-preview__head">
            <p className="onb-map__title">{title(kind)}</p>
            <Badge tone="outline">{tTry("sample")}</Badge>
          </div>
          <ContributionGrid weeks="fit" today={ownerToday} levelOf={(date) => sampleLevel(date, ownerToday)} ownChange pulse play={play} />
        </div>
      </div>
    </>
  );
}
