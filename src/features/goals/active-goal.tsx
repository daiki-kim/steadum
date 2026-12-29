"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { useSaveAction } from "@/client/use-save-field";
import type { BodyGoal, BodyGoalEndStatus, BodyGoalsView } from "@/shared/goals";
import { Button } from "@/ui";
import { ConfirmDialog, SaveStatus } from "@/ui/save";

import { useGoalFormat } from "./format";
import { GoalFigures } from "./goal-figures";
import { GOALS_API, goalsKey } from "./queries";

/** Slots of the end actions; `GoalNotices` reports a conflict or refusal on them. */
export const END_GOAL_SLOT_PREFIX = "goal-end:";

function useEndGoal(goal: BodyGoal, status: BodyGoalEndStatus, label: string) {
  // Built on confirm from the goal as displayed, so the request names the version the dialog showed.
  const goalRef = useRef(goal);
  useEffect(() => {
    goalRef.current = goal;
  });
  return useSaveAction({
    slot: `${END_GOAL_SLOT_PREFIX}${goal.id}:${status}`,
    label,
    request: () => ({ method: "PATCH", path: `${GOALS_API}/${goalRef.current.id}`, body: { version: goalRef.current.version, status } }),
    confirm: true,
    invalidates: [[...goalsKey]],
  });
}

/**
 * The active goal (spec 9.2 figures) with its two endings, achieved and cancelled
 * (spec 9.1), each after a confirmation that names the goal.
 */
export function ActiveGoal({ view, goal }: { view: BodyGoalsView; goal: BodyGoal }) {
  const t = useTranslations("goals");
  const fmt = useGoalFormat();
  const summary = fmt.target(goal);
  const achieve = useEndGoal(goal, "achieved", t("active.achieveAction"));
  const cancel = useEndGoal(goal, "cancelled", t("active.cancelAction"));

  return (
    <div className="goal-active">
      <p className="goal-active__target">{summary}</p>
      <GoalFigures goal={goal} current={view.current} serverToday={view.today} />
      <div className="goal-active__actions">
        <Button onClick={achieve.run}>{t("active.achieve")}</Button>
        <Button variant="ghost" onClick={cancel.run}>
          {t("active.cancel")}
        </Button>
      </div>
      <div className="goal-active__status">
        <SaveStatus state={achieve.state} label={t("active.achieveAction")} reason={achieve.reason} onRetry={achieve.retry} onDiscard={achieve.discard} />
        <SaveStatus state={cancel.state} label={t("active.cancelAction")} reason={cancel.reason} onRetry={cancel.retry} onDiscard={cancel.discard} />
      </div>
      <ConfirmDialog
        open={achieve.confirming}
        title={t("active.achieveTitle")}
        description={t("active.achieveBody", { summary })}
        confirmLabel={t("active.achieve")}
        // Achieving is the outcome worked for, not a loss: the confirm is the primary, not danger red (FIX-32).
        tone="primary"
        onConfirm={achieve.confirm}
        onCancel={achieve.cancel}
      />
      <ConfirmDialog
        open={cancel.confirming}
        title={t("active.cancelTitle")}
        description={t("active.cancelBody", { summary })}
        confirmLabel={t("active.cancel")}
        onConfirm={cancel.confirm}
        onCancel={cancel.cancel}
      />
    </div>
  );
}
