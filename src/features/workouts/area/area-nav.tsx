"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { AreaNav } from "@/ui";

/*
 * The Workouts area's own navigation (UX-1): the day record, the history, the exercise catalog and
 * the templates, in the shared area nav (src/ui/area-nav.tsx, UX-10), above every screen of the
 * area but a session (src/app/(app)/workouts/layout.tsx). The hrefs are written here rather than
 * imported: the templates feature uses this module, and its index would make a cycle.
 */
const SESSIONS_PREFIX = "/workouts/sessions/";

export function WorkoutAreaNav() {
  const t = useTranslations("workoutArea");
  const pathname = usePathname() ?? "";
  // The session screen is where sets are recorded: its first set must stay on the first phone
  // screen, and it has its own way back to the day (decisions UX-1).
  if (pathname.startsWith(SESSIONS_PREFIX)) return null;
  return (
    <AreaNav
      label={t("label")}
      sections={[
        { href: "/workouts", label: t("day") },
        { href: "/workouts/history", label: t("history") },
        { href: "/workouts/exercises", label: t("exercises") },
        { href: "/workouts/templates", label: t("templates") },
      ]}
    />
  );
}
