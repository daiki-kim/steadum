"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback } from "react";

import { formatDayWithWeekday } from "@/shared/time";

import { parseDecimal, type BodyDraft } from "./draft";

/**
 * A body figure with its unit: one form on every screen and in both locales (FIX-28: Progress wrote
 * "24.9%" in English, Today, Body and Goals "24.9 %"). The space is a no-break space, so the value and
 * its unit never part at a line end.
 */
export function withBodyUnit(value: string, unit: "kg" | "%"): string {
  return `${value}\u00a0${unit}`;
}

/** A body fat percentage as every screen shows it ("24.9 %"). */
export function formatBodyFat(value: string): string {
  return withBodyUnit(value, "%");
}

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
      // Each figure joins its unit with a no-break space, so 「17 %」 never parts at a line end (FIX-32).
      values.bodyFatPercent === null
        ? t("summaryWeightOnly", { weight: withBodyUnit(number(values.weightKg), "kg") })
        : t("summaryWithFat", { weight: withBodyUnit(number(values.weightKg), "kg"), bodyFat: formatBodyFat(number(values.bodyFatPercent)) }),
    [number, t],
  );

  /** A draft's summary; inputs that are not numbers are shown as typed. */
  const draftSummary = useCallback(
    (draft: BodyDraft) => {
      const weight = parseDecimal(draft.weight);
      const bodyFat = parseDecimal(draft.bodyFat);
      if (typeof weight !== "number" || bodyFat === "invalid") return `${withBodyUnit(draft.weight, "kg")} / ${formatBodyFat(draft.bodyFat)}`;
      return summary({ weightKg: weight, bodyFatPercent: bodyFat });
    },
    [summary],
  );

  return { date, number, summary, draftSummary };
}
