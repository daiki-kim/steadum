"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { useOwnerToday } from "@/client/use-owner-today";
import { BodyGoalPanel } from "@/features/goals";
import { CONTRIBUTIONS_QUERY_KEY, ContributionMaps } from "@/features/heatmap";
import type { TrendNutrient } from "@/shared/nutrition-trend";
import { PROGRESS_RANGES, type ProgressRange } from "@/shared/workouts/progress";
import { DashboardLayout, FrameNotices, Section, SegmentedControl } from "@/ui";

import { BodyTrendCard } from "./body-trend";
import { ExerciseProgressLinks } from "./exercise-links";
import { NutritionTrendCard } from "./nutrition-trend";
import { rangePeriod } from "./queries";

import "./progress.css";

export const PROGRESS_HREF = "/progress";

export type ProgressScreenProps = {
  initialRange: ProgressRange;
  initialNutrient: TrendNutrient;
};

/**
 * `/progress` (spec 3.3 Progress): the two consistency maps (spec 11), the calories and PFC
 * and body composition trends over one chosen period (spec 7.7, 8.2), the body goal panel
 * (spec 9.2) and the way to Exercise progress (spec 6.7).
 *
 * The period and the nutrient shown live in the URL query
 * (`?range=&nutrient=`), written with `history.replaceState` like the exercise
 * progress screen, so a reload keeps them. The period ends on the owner's
 * today, which follows the clock: past midnight the trends ask for the new
 * period and the maps are read again, so their tab stop returns to the new
 * today (B-040).
 */
export function ProgressScreen({ initialRange, initialNutrient }: ProgressScreenProps) {
  const t = useTranslations("progressScreen");
  const tPage = useTranslations("pages.progress");
  const queryClient = useQueryClient();
  const today = useOwnerToday();
  const [range, setRange] = useState(initialRange);
  const [nutrient, setNutrient] = useState(initialNutrient);
  const period = rangePeriod(range, today);

  // A new day: the maps' 53 weeks end on another day, so read them again.
  const shownDay = useRef(today);
  useEffect(() => {
    if (shownDay.current === today) return;
    shownDay.current = today;
    void queryClient.invalidateQueries({ queryKey: CONTRIBUTIONS_QUERY_KEY });
  }, [today, queryClient]);

  const writeUrl = (nextRange: ProgressRange, nextNutrient: TrendNutrient) => {
    const params = new URLSearchParams({ range: nextRange, nutrient: nextNutrient });
    window.history.replaceState(window.history.state, "", `${PROGRESS_HREF}?${params}`);
  };
  const onRange = (next: ProgressRange) => {
    setRange(next);
    writeUrl(next, nutrient);
  };
  const onNutrient = (next: TrendNutrient) => {
    setNutrient(next);
    writeUrl(range, next);
  };

  return (
    <>
      <h1 className="ui-page-title pg-title">{tPage("title")}</h1>
      <FrameNotices />
      {/* Four groups (UI-8), each a short h2 over its cards: the maps, the trends (the period in the group's
          header row), the goal and the recent exercises. One column on a phone in this order. */}
      <DashboardLayout>
        <Section title={tPage("mapsTitle")} className="pg-maps">
          <ContributionMaps headingLevel={3} />
        </Section>
        <Section
          title={t("trendsTitle")}
          className="pg-trends"
          actions={
            <div className="pg-controls pg-controls--range">
              <SegmentedControl
                label={t("rangeLabel")}
                options={PROGRESS_RANGES.map((value) => ({ value, label: t(`range.${value}`) }))}
                value={range}
                onChange={onRange}
              />
            </div>
          }
        >
          <div className="pg-trends__cards">
            <NutritionTrendCard period={period} range={range} nutrient={nutrient} onNutrient={onNutrient} />
            <BodyTrendCard period={period} range={range} />
          </div>
        </Section>
        <div className="pg-side">
          <Section title={t("groups.goal")} className="pg-goal">
            <BodyGoalPanel headingLevel={3} />
          </Section>
          <Section title={t("groups.exercises")} className="pg-exercises-group">
            <ExerciseProgressLinks />
          </Section>
        </div>
      </DashboardLayout>
    </>
  );
}
