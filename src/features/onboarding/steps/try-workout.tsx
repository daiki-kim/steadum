"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { useOwnerToday } from "@/client/use-owner-today";
import { contributionLevel } from "@/shared/contributions";
import { Badge, Button, ContributionGrid, ListItem } from "@/ui";

import "./try.css";

/**
 * The workout sample: no set to start (today's square empty, so the first press visibly fills it), and at most 5.
 * Five is the first count at level 2 (spec 11.2), so the presses show a second level change, and five rows still fit
 * the desktop panel.
 */
export const WORKOUT_SAMPLE = { startSets: 0, maxSets: 5, weight: 60, reps: 8 } as const;

/**
 * Step 2 or 3 (spec 4.5): logging a set, with sample data only. Each press appends a 60 kg × 8 set (the
 * list-insert motion), moves today's square to the level the 継続マップ gives that many sets (spec 11.2, the
 * function the server's contributions use) and says it in the caption, a polite live region. At the cap the
 * button stays focusable with its label, as aria-disabled. The sample is this component's state: it starts over
 * each time the step is shown, and it is never saved, cached or sent (no save state on its rows).
 */
export function TryWorkoutStep({ today }: { today: string }) {
  const t = useTranslations("onboardingTry");
  const nav = useTranslations("nav");
  const session = useTranslations("workouts.session");
  const heatmap = useTranslations("heatmap");
  const day = useTranslations("today");
  const ownerToday = useOwnerToday(today);
  const [sets, setSets] = useState<number>(WORKOUT_SAMPLE.startSets);
  const full = sets >= WORKOUT_SAMPLE.maxSets;
  const level = contributionLevel("workouts", sets);
  return (
    <div className="onb-preview ui-area--workout" data-sample="workout">
      <div className="onb-preview__head">
        <p className="onb-map__title">{nav("workouts")}</p>
        <Badge tone="outline">{t("sample")}</Badge>
      </div>
      {sets > 0 ? (
        <ol className="onb-try__rows">
          {Array.from({ length: sets }, (_, index) => (
            <ListItem key={index} className="onb-try__row" entered={index >= WORKOUT_SAMPLE.startSets}>
              <span className="onb-try__index">{index + 1}</span>
              <span>{t("workout.set", { weight: WORKOUT_SAMPLE.weight, reps: WORKOUT_SAMPLE.reps })}</span>
            </ListItem>
          ))}
        </ol>
      ) : null}
      <Button variant="secondary" block className="onb-try__add" aria-disabled={full || undefined} onClick={() => setSets((count) => Math.min(count + 1, WORKOUT_SAMPLE.maxSets))}>
        <span aria-hidden="true">＋</span> {session("sets.addShort")}
      </Button>
      <ContributionGrid weeks="fit" today={ownerToday} levelOf={(date) => (date === ownerToday ? level : 0)} ownChange />
      <p className="onb-caption" role="status">
        <strong>{day("title")}</strong> {heatmap(`workouts.legend.level${level}`)}
      </p>
    </div>
  );
}
