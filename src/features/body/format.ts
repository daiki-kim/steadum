"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback } from "react";

import { formatDayWithWeekday } from "@/shared/time";

import { parseDecimal, type BodyDraft } from "./draft";

/** Display helpers shared by the body screens: dates of local days, kg and %, and a one-line summary. */
export function useBodyFormat() {
  const format = useFormatter();
  const t = useTranslations("body");
  const locale = useLocale();

  // A local date is a calendar day, not an instant (2026/11/29 (Sun), UX-6).
  const date = useCallback(
    (value: string) => formatDayWithWeekday(value, locale),
    [locale],
  );
  const number = useCallback((value: number) => format.number(value, { maximumFractionDigits: 2 }), [format]);

  const summary = useCallback(
    (values: { weightKg: number; bodyFatPercent: number | null }) =>
      values.bodyFatPercent === null
        ? t("summaryWeightOnly", { weight: number(values.weightKg) })
        : t("summaryWithFat", { weight: number(values.weightKg), bodyFat: number(values.bodyFatPercent) }),
    [number, t],
  );

  /** A draft's summary; inputs that are not numbers are shown as typed. */
  const draftSummary = useCallback(
    (draft: BodyDraft) => {
      const weight = parseDecimal(draft.weight);
      const bodyFat = parseDecimal(draft.bodyFat);
      if (typeof weight !== "number" || bodyFat === "invalid") return `${draft.weight} kg / ${draft.bodyFat} %`;
      return summary({ weightKg: weight, bodyFatPercent: bodyFat });
    },
    [summary],
  );

  return { date, number, summary, draftSummary };
}
