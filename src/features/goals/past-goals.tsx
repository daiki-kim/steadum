"use client";

import { useTranslations } from "next-intl";

import type { BodyGoal } from "@/shared/goals";
import { Badge, EmptyState } from "@/ui";

import { useGoalFormat } from "./format";

/** Past achieved and cancelled goals (spec 9.2), most recently ended first. The status is a word, not only a color. */
export function PastGoals({ goals }: { goals: BodyGoal[] }) {
  const t = useTranslations("goals");
  const fmt = useGoalFormat();
  if (goals.length === 0) return <EmptyState headingLevel={3} title={t("past.empty")} />;
  return (
    <ul className="goal-past">
      {goals.map((goal) => (
        <li key={goal.id} className="goal-past__item">
          <div className="goal-past__head">
            <Badge tone={goal.status === "achieved" ? "accent" : undefined}>{t(`status.${goal.status}`)}</Badge>
            <span className="goal-past__target">{fmt.target(goal)}</span>
          </div>
          <p className="goal-past__meta">
            <span>{t("period", { start: fmt.date(goal.startedOn), end: goal.endedOn ? fmt.date(goal.endedOn) : "" })}</span>
            <span>{t("past.startValues", { summary: fmt.startValues(goal.startWeightKg, goal.startBodyFatPercent) })}</span>
            {goal.deadline ? (
              <span>
                {t("deadline")}: {fmt.date(goal.deadline)}
              </span>
            ) : null}
          </p>
        </li>
      ))}
    </ul>
  );
}
