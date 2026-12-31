"use client";

import { useTranslations } from "next-intl";

import { useOwnerToday } from "@/client/use-owner-today";
import { Badge, ContributionGrid } from "@/ui";

import "./try.css";

/**
 * Step 2 or 3 (spec 4.5): logging a meal, with sample data only, in the meal area. A static preview for now
 * (ONB-4): breakfast not logged yet and today's square at rest, under the Sample chip; nothing is pressed,
 * saved or sent.
 */
export function TryMealStep({ today }: { today: string }) {
  const t = useTranslations("onboardingTry");
  const meals = useTranslations("meals");
  const day = useTranslations("today");
  const ownerToday = useOwnerToday(today);
  return (
    <div className="onb-preview ui-area--meal" data-sample="meal">
      <div className="onb-preview__head">
        <p className="onb-map__title">{t("meal.slot", { meal: meals("meal.breakfast"), state: day("meals.notLogged") })}</p>
        <Badge tone="outline">{t("sample")}</Badge>
      </div>
      <ContributionGrid weeks="fit" today={ownerToday} levelOf={() => 0} />
    </div>
  );
}
