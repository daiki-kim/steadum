"use client";

import { useFormatter } from "next-intl";
import { useCallback } from "react";

import { useWorkoutFormat } from "@/features/workouts/history";
import { withMinusSign } from "@/shared/figures";

/**
 * Display helpers of the progress screen: the workout screens' dates (one
 * calendar-day format across the progress charts) and numbers with a sign.
 */
export function useProgressFormat() {
  const format = useFormatter();
  const { day, shortDay } = useWorkoutFormat();
  /** Up to 2 decimals: kcal and grams are kept to 2–3 places, more is noise on a chart. */
  const number = useCallback((value: number) => format.number(value, { maximumFractionDigits: 2 }), [format]);
  /** A change with its sign (+1.2, −0.5 with U+2212 as the minus, FIX-32; ±0). */
  const signed = useCallback(
    (value: number) => (value === 0 ? "±0" : withMinusSign(format.number(value, { maximumFractionDigits: 2, signDisplay: "always" }))),
    [format],
  );
  return { day, shortDay, number, signed };
}
