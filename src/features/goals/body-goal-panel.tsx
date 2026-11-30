"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { Card, Loading, Unavailable } from "@/ui";

import { useGoalFormat } from "./format";
import { GoalFigures } from "./goal-figures";
import { fetchGoals, goalsKey } from "./queries";

import "./goals.css";

export type BodyGoalPanelProps = {
  /** Level of the panel's title (the figures' headings are one below). */
  headingLevel?: 2 | 3;
  className?: string;
  /**
   * `compact` on the Today screen (B-042): the target, then per series "Current"
   * (with its record date) and "To target", and the deadline. `full` (default) shows
   * every figure of spec 9.2.
   */
  variant?: "full" | "compact";
};

/**
 * The goal panel of the Today (B-042) and Progress (B-041) screens: the
 * active goal's figures (spec 9.2) with a link to `/progress/goals`, or a link
 * to set one. Reads `GET /api/v1/body-goals` itself, and follows body composition saves
 * (its query sits under the body composition key). Carries the spec 15 disclaimer.
 */
export function BodyGoalPanel({ headingLevel = 2, className, variant = "full" }: BodyGoalPanelProps) {
  const t = useTranslations("goals");
  const fmt = useGoalFormat();
  const goals = useQuery({ queryKey: goalsKey, queryFn: fetchGoals });
  const view = goals.data;

  return (
    <Card title={t("panel.title")} headingLevel={headingLevel} region className={["goal-panel", variant === "compact" && "goal-panel--compact", className].filter(Boolean).join(" ")} data-testid="body-goal-panel">
      {goals.isPending ? (
        <Loading />
      ) : !view ? (
        <Unavailable headingLevel={headingLevel === 2 ? 3 : 4} onRetry={() => void goals.refetch()} />
      ) : view.active ? (
        <>
          <p className="goal-panel__target">{fmt.target(view.active)}</p>
          <GoalFigures goal={view.active} current={view.current} serverToday={view.today} headingLevel={headingLevel === 2 ? 3 : 4} variant={variant} />
          <Link className="ui-button ui-button--secondary" href="/progress/goals">
            {t("panel.open")}
          </Link>
        </>
      ) : (
        <>
          <p className="goal-panel__empty">{t("panel.empty")}</p>
          <Link className="ui-button ui-button--secondary" href="/progress/goals">
            {t("panel.set")}
          </Link>
        </>
      )}
      {/* A failed refetch keeps the last figures but says they may be out of date. */}
      {view && goals.isError ? <Unavailable headingLevel={headingLevel === 2 ? 3 : 4} onRetry={() => void goals.refetch()} /> : null}
      <p className="goal-disclaimer">{t("disclaimer")}</p>
    </Card>
  );
}
