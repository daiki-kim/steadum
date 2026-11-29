"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { Card, EmptyState, Loading, Unavailable } from "@/ui";

import { ActiveGoal } from "./active-goal";
import { GoalForm } from "./goal-form";
import { GoalNotices } from "./goal-notices";
import { PastGoals } from "./past-goals";
import { fetchGoals, goalsKey } from "./queries";

import "./goals.css";

/**
 * `/progress/goals` (spec 9): the active goal with its figures and endings,
 * the form that starts a new goal (only while none is active, spec 17.3) and
 * the past goals.
 */
export function GoalsScreen() {
  const t = useTranslations("goals");
  const goals = useQuery({ queryKey: goalsKey, queryFn: fetchGoals });
  const view = goals.data;

  return (
    <>
      <div className="goal-screen__head">
        <Link className="goal-screen__back" href="/progress">
          {t("backToProgress")}
        </Link>
        <h1 className="ui-page-title">{t("title")}</h1>
      </div>
      <GoalNotices />
      {goals.isPending ? (
        <Loading />
      ) : !view ? (
        <Unavailable onRetry={() => void goals.refetch()} />
      ) : (
        <div className="goal-screen">
          <Card title={t("active.title")} region feature className="goal-screen__active" data-testid="goal-active">
            {view.active ? (
              <ActiveGoal key={view.active.id} view={view} goal={view.active} />
            ) : (
              <EmptyState title={t("active.emptyTitle")} headingLevel={3} />
            )}
          </Card>
          <Card title={t("new.title")} region className="goal-screen__new" data-testid="goal-new">
            {view.active ? <p className="goal-screen__end-first">{t("new.endFirst")}</p> : <GoalForm view={view} />}
          </Card>
          <Card title={t("past.title")} region className="goal-screen__past" data-testid="goal-past">
            <PastGoals goals={view.past} />
          </Card>
          {goals.isError ? <Unavailable onRetry={() => void goals.refetch()} /> : null}
        </div>
      )}
      <p className="goal-disclaimer">{t("disclaimer")}</p>
    </>
  );
}
