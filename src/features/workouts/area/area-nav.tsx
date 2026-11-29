"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import "./area.css";

/*
 * The Workouts area's own navigation (UX-1): the day record, the history, the
 * exercise catalog and the templates, as button-shaped links in one row above
 * every screen of the area but a session (src/app/(app)/workouts/layout.tsx), so they sit at
 * the same place with the same look everywhere. The hrefs are written here
 * rather than imported: the templates feature uses this module, and its index
 * would make a cycle.
 */
const SECTIONS = [
  { key: "day", href: "/workouts" },
  { key: "history", href: "/workouts/history" },
  { key: "exercises", href: "/workouts/exercises" },
  { key: "templates", href: "/workouts/templates" },
] as const;

type Section = (typeof SECTIONS)[number]["key"];

const SESSIONS_PREFIX = "/workouts/sessions/";

/** Which section `pathname` belongs to: the three sub-areas by prefix, everything else (a day, a session) is the record. */
export function workoutSectionOf(pathname: string): Section {
  for (const section of SECTIONS.slice(1)) {
    if (pathname === section.href || pathname.startsWith(`${section.href}/`)) return section.key;
  }
  return "day";
}

/**
 * Derived from the URL (DESIGN.md: never component state). The section's own
 * screen is `aria-current="page"`; a screen inside it (a date, an exercise,
 * its progress, a template) marks the section with `aria-current="true"`.
 */
export function WorkoutAreaNav() {
  const t = useTranslations("workoutArea");
  const pathname = usePathname();
  // The session screen is where sets are recorded: its first set must stay on the first phone
  // screen, and it has its own way back to the day (decisions UX-1).
  if (pathname.startsWith(SESSIONS_PREFIX)) return null;
  const current = workoutSectionOf(pathname);
  const labels: Record<Section, string> = { day: t("day"), history: t("history"), exercises: t("exercises"), templates: t("templates") };
  return (
    <nav className="wk-area-nav" aria-label={t("label")}>
      {SECTIONS.map((section) => {
        const here = section.key === current;
        return (
          <Link
            key={section.key}
            className={["wk-area-nav__link", here && "wk-area-nav__link--current"].filter(Boolean).join(" ")}
            href={section.href}
            aria-current={here ? (pathname === section.href ? "page" : "true") : undefined}
          >
            {labels[section.key]}
          </Link>
        );
      })}
    </nav>
  );
}
