"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { Card, EmptyState, LogLayout, Page, ResourceView } from "@/ui";

import { ActiveGoal } from "./active-goal";
import { GoalForm } from "./goal-form";
import { GoalNotices } from "./goal-notices";
import { PastGoals } from "./past-goals";
import { fetchGoals, goalsKey } from "./queries";

import "./goals.css";

/**
 * `/progress/goals` (spec 9): the active goal with its figures and endings,
 * the form that starts a new goal (only while none is active, spec 17.3; FIX-28 hides its card
 * meanwhile) and the past goals. Every card is the plain card, so stacked cards share one inner edge.
 */
export function GoalsScreen() {
  const t = useTranslations("goals");
  const goals = useQuery({ queryKey: goalsKey, queryFn: fetchGoals });
  // A start takes the form away with its button once the new goal is read: focus moves to the active goal's
  // heading then, not to the page's start (FIX-32) — only while the user is still at the form (focus in it, or
  // dropped to the page when its busy button was disabled or the form left). Focus moved elsewhere meanwhile stays.
  const [focusActive, setFocusActive] = useState(false);
  const activeCard = useRef<HTMLElement>(null);
  const newCard = useRef<HTMLElement>(null);
  const activeId = goals.data?.active?.id ?? null;
  const stillAtForm = () => {
    const focused = document.activeElement;
    return focused === null || focused === document.body || newCard.current?.contains(focused) === true;
  };
  useEffect(() => {
    if (!focusActive || activeId === null) return;
    const heading = activeCard.current?.querySelector<HTMLElement>(".ui-card__title");
    if (!heading) return;
    if (stillAtForm()) {
      heading.tabIndex = -1;
      heading.focus();
    }
    setFocusActive(false);
  }, [focusActive, activeId]);
  return (
    <Page back={{ href: "/progress", label: t("backToProgress") }} title={t("title")} notices={<GoalNotices />}>
      <ResourceView query={goals}>
        {(view) => (
          <LogLayout
            side={
              <>
                <Card ref={activeCard} title={t("active.title")} region data-testid="goal-active">
                  {view.active ? (
                    <ActiveGoal key={view.active.id} view={view} goal={view.active} />
                  ) : (
                    <EmptyState title={t("active.emptyTitle")} headingLevel={3} />
                  )}
                </Card>
                {/* Only while no goal is active (spec 17.3): an active goal ends first, by its own actions above. */}
                {view.active ? null : (
                  <Card ref={newCard} title={t("new.title")} region data-testid="goal-new">
                    <GoalForm view={view} onStarted={() => setFocusActive(stillAtForm())} />
                  </Card>
                )}
              </>
            }
          >
            <Card title={t("past.title")} region data-testid="goal-past">
              <PastGoals goals={view.past} />
            </Card>
          </LogLayout>
        )}
      </ResourceView>
      <p className="goal-disclaimer">{t("disclaimer")}</p>
    </Page>
  );
}
