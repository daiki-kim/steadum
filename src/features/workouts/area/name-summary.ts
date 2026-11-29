"use client";

import { useTranslations } from "next-intl";

/** How many names a one-line summary shows before "and n more". */
export const SUMMARY_NAMES = 3;

/**
 * A list of names as one short line (copy guidelines 3: no long runs): the
 * first three joined with " · ", then "and n more" for the rest.
 */
export function summarizeNames(names: readonly string[], more: (count: number) => string, max = SUMMARY_NAMES): string {
  if (names.length <= max) return names.join(" · ");
  return `${names.slice(0, max).join(" · ")} ${more(names.length - max)}`;
}

export function useNameSummary() {
  const t = useTranslations("workoutArea");
  return (names: readonly string[]) => summarizeNames(names, (count) => t("more", { count }));
}

/**
 * A template's exercises as one line, "n exercises · A · B · C and n more": the one
 * wording of the template list and of "Start from a template" (UX-4: one
 * `exerciseCount` message instead of a copy per screen). Empty for no names.
 */
export function useTemplateExercisesSummary() {
  const t = useTranslations("workoutArea");
  const summary = useNameSummary();
  return (names: readonly string[]) => (names.length === 0 ? "" : `${t("exerciseCount", { count: names.length })} · ${summary(names)}`);
}
