"use client";

import { useTranslations } from "next-intl";

import { useOwnerToday } from "@/client/use-owner-today";
import { Badge, ContributionGrid } from "@/ui";

import "./try.css";

/**
 * Step 2 or 3 (spec 4.5): logging a set, with sample data only. A static preview for now (ONB-4): one sample
 * set and today's square at rest, under the Sample chip; nothing is pressed, saved or sent.
 */
export function TryWorkoutStep({ today }: { today: string }) {
  const t = useTranslations("onboardingTry");
  const nav = useTranslations("nav");
  const ownerToday = useOwnerToday(today);
  return (
    <div className="onb-preview ui-area--workout" data-sample="workout">
      <div className="onb-preview__head">
        <p className="onb-map__title">{nav("workouts")}</p>
        <Badge tone="outline">{t("sample")}</Badge>
      </div>
      <ol className="onb-try__rows">
        <li className="onb-try__row">
          <span className="onb-try__index">1</span>
          <span>{t("workout.set", { weight: 60, reps: 8 })}</span>
        </li>
      </ol>
      <ContributionGrid weeks="fit" today={ownerToday} levelOf={() => 0} />
    </div>
  );
}
