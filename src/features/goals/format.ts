"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback } from "react";

import type { BodyGoal } from "@/shared/goals";
import { daysUntil } from "@/shared/goals";

/** Display helpers of the goal screens: kg / %, signed differences, local dates and goal summaries. */
export function useGoalFormat() {
  const format = useFormatter();
  const t = useTranslations("goals");

  const number = useCallback((value: number) => format.number(value, { maximumFractionDigits: 2 }), [format]);
  const value = useCallback((amount: number | null, unit: string) => (amount === null ? t("noValue") : `${number(amount)} ${unit}`), [number, t]);
  /** A difference with its sign (+ / -), `±0` at zero and `—` when it cannot be computed. */
  const signed = useCallback(
    (amount: number | null, unit: string) => {
      if (amount === null) return t("noDifference");
      if (amount === 0) return t("zero", { unit });
      return `${format.number(amount, { maximumFractionDigits: 2, signDisplay: "always" })} ${unit}`;
    },
    [format, t],
  );
  // A local date is a calendar day, not an instant: format it at UTC midnight in UTC.
  const date = useCallback(
    (local: string) => format.dateTime(new Date(`${local}T00:00:00Z`), { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" }),
    [format],
  );
  const target = useCallback(
    (goal: Pick<BodyGoal, "targetWeightKg" | "targetBodyFatPercent">) =>
      goal.targetBodyFatPercent === null
        ? t("targetSummary", { weight: number(goal.targetWeightKg) })
        : t("targetSummaryWithFat", { weight: number(goal.targetWeightKg), bodyFat: number(goal.targetBodyFatPercent) }),
    [number, t],
  );
  /**
   * The deadline in three parts: the words before the date, the date, and the
   * words after it (the days left / overdue, which change with today). The
   * message is formatted with a marker in place of the date and split there,
   * so each locale keeps its own word order.
   */
  const deadlineParts = useCallback(
    (goal: Pick<BodyGoal, "deadline">, today: string): { before: string; date: string | null; after: string } => {
      if (goal.deadline === null) return { before: t("noDeadline"), date: null, after: "" };
      const days = daysUntil(today, goal.deadline);
      const marker = "\u0000";
      const text = days > 0 ? t("daysLeft", { date: marker, days }) : days === 0 ? t("dueToday", { date: marker }) : t("overdue", { date: marker, days: -days });
      const [before = "", after = ""] = text.split(marker);
      return { before, date: date(goal.deadline), after };
    },
    [date, t],
  );
  const deadline = useCallback(
    (goal: Pick<BodyGoal, "deadline">, today: string) => {
      const parts = deadlineParts(goal, today);
      return `${parts.before}${parts.date ?? ""}${parts.after}`;
    },
    [deadlineParts],
  );
  const startValues = useCallback(
    (weight: number | null, bodyFat: number | null) =>
      weight === null && bodyFat === null
        ? t("noValue")
        : bodyFat === null
          ? t("new.startWeightOnly", { weight: weight === null ? t("noValue") : number(weight) })
          : t("new.startWithFat", { weight: weight === null ? t("noValue") : number(weight), bodyFat: number(bodyFat) }),
    [number, t],
  );

  return { number, value, signed, date, target, deadline, deadlineParts, startValues };
}
