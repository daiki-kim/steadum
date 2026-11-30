"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/*
 * An area's own navigation (UX-1, shared by Workouts and Meals since UX-10): its sections as
 * button-shaped links in one row, in a thin-lined track above the heading, rendered once by the
 * area's layout so it sits at the same place on every screen of the area. The current section is
 * a quiet fill with a bar in the area accent (`--color-accent`, switched by `.ui-area--meal`), so
 * the same component reads green in Workouts and sky blue in Meals (styles in components.css).
 */
export type AreaSection = { href: string; label: string };

/**
 * Which section `pathname` belongs to, as an index into `hrefs`: a later section when the path is
 * its href or under it, otherwise the first one (the area's own record: `/meals`, `/meals/<date>`).
 */
export function areaSectionOf(pathname: string, hrefs: readonly string[]): number {
  for (let index = 1; index < hrefs.length; index += 1) {
    const href = hrefs[index]!;
    if (pathname === href || pathname.startsWith(`${href}/`)) return index;
  }
  return 0;
}

/**
 * Derived from the URL (DESIGN.md: never component state). The section's own screen is
 * `aria-current="page"`; a screen inside it (a date, a detail, a new item) is `"true"`.
 */
export function AreaNav({ label, sections }: { label: string; sections: readonly AreaSection[] }) {
  const pathname = usePathname() ?? "";
  const current = areaSectionOf(
    pathname,
    sections.map((section) => section.href),
  );
  return (
    <nav className="ui-area-nav" aria-label={label}>
      {sections.map((section, index) => {
        const here = index === current;
        return (
          <Link
            key={section.href}
            className={here ? "ui-area-nav__link ui-area-nav__link--current" : "ui-area-nav__link"}
            href={section.href}
            aria-current={here ? (pathname === section.href ? "page" : "true") : undefined}
          >
            {section.label}
          </Link>
        );
      })}
    </nav>
  );
}
