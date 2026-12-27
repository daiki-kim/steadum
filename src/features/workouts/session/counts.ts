"use client";

import { useTranslations } from "next-intl";

import { clockText } from "@/features/workouts/history";

import { isCardioOnly, recordedCounts, recordKind, type WorkoutSession } from "./model";

/**
 * The recorded counts of a session as text (WK-5): strength working sets as
 * 本番 N セット and cardio entries as 記録 N 件, never one counted as the
 * other. A session names the counts it has (`recordKind`).
 */
export function useRecordCounts() {
  const t = useTranslations("workouts.counts");
  return (session: WorkoutSession): string[] => {
    const kind = recordKind(session);
    const counts = recordedCounts(session);
    return [kind === "entries" ? null : t("sets", { count: counts.sets }), kind === "sets" ? null : t("entries", { count: counts.entries })].filter(
      (part) => part !== null,
    );
  };
}

/** The cardio time of a session as a labelled clock, 有酸素 40:15 / cardio 40:15 (WK-5): never a bare time next to the counts. */
export function useCardioTimeText() {
  const t = useTranslations("workouts.counts");
  return (seconds: number): string => t("cardioTime", { time: clockText(seconds) });
}

/**
 * The summary rows of the counts: recorded working sets unless the session is
 * cardio alone, and cardio entries when it has a cardio exercise.
 */
export function useCountRows() {
  const t = useTranslations("workouts.session.summary");
  return (session: WorkoutSession): Array<[string, string]> => {
    const counts = recordedCounts(session);
    const cardio = session.exercises.some((entry) => entry.recordMode === "cardio");
    return [
      ...(isCardioOnly(session) ? [] : ([[t("workingSets"), String(counts.sets)]] as Array<[string, string]>)),
      ...(cardio ? ([[t("cardioEntries"), String(counts.entries)]] as Array<[string, string]>) : []),
    ];
  };
}
