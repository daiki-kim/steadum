"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback } from "react";

import { formatBodyFat, withBodyUnit } from "@/features/body";
import { withMinusSign } from "@/shared/figures";
import type { BodyGoal } from "@/shared/goals";
import { daysUntil } from "@/shared/goals";
import { formatDay } from "@/shared/time";

/** Display helpers of the goal screens: kg / %, signed differences, local dates and goal summaries. */
export function useGoalFormat() {
  const format = useFormatter();
  const t = useTranslations("goals");

  const number = useCallback((value: number) => format.number(value, { maximumFractionDigits: 2 }), [format]);
  // Value and unit as on every body screen (FIX-28: one body fat form), never parted at a line end.
  const value = useCallback((amount: number | null, unit: "kg" | "%") => (amount === null ? t("noValue") : withBodyUnit(number(amount), unit)), [number, t]);
  /** A difference with its sign (+ / − U+2212, FIX-32), `±0` at zero and `—` when it cannot be computed. */
  const signed = useCallback(
    (amount: number | null, unit: "kg" | "%") => {
      if (amount === null) return t("noDifference");
      if (amount === 0) return withBodyUnit("±0", unit);
      return withBodyUnit(withMinusSign(format.number(amount, { maximumFractionDigits: 2, signDisplay: "always" })), unit);
    },
    [format, t],
  );
  /** A local date in the one full-date form (2026/06/15, UI-1). */
  const date = formatDay;
  const target = useCallback(
    (goal: Pick<BodyGoal, "targetWeightKg" | "targetBodyFatPercent">) =>
      // Each figure joins its unit with a no-break space (withBodyUnit), so 「17 %」 never parts at a line end (FIX-32).
      goal.targetBodyFatPercent === null
        ? t("targetSummary", { weight: withBodyUnit(number(goal.targetWeightKg), "kg") })
        : t("targetSummaryWithFat", { weight: withBodyUnit(number(goal.targetWeightKg), "kg"), bodyFat: formatBodyFat(number(goal.targetBodyFatPercent)) }),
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
          ? t("new.startWeightOnly", { weight: weight === null ? t("noValue") : withBodyUnit(number(weight), "kg") })
          : t("new.startWithFat", { weight: weight === null ? t("noValue") : withBodyUnit(number(weight), "kg"), bodyFat: formatBodyFat(number(bodyFat)) }),
    [number, t],
  );

  return { number, value, signed, date, target, deadline, deadlineParts, startValues };
}
