"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { Icon } from "../icons";
import { areaFromPathname, areaHref, navAreas, type NavArea } from "./nav";

/**
 * The five area links; the current one is read from the URL and marked with `aria-current`.
 * The meals item is a meal area (UX-8): when current, its text and bar are the meal accent.
 * A Settings category page (`/settings/<slug>`, DESIGN-6) marks Settings `aria-current="true"`:
 * a page inside the area, not the list. A screen outside the five areas (the news page, the
 * admin console, DESIGN-9) marks none; its chrome link carries the mark instead.
 * A dated URL (`/meals/2026-09-12`) is the area's own screen for that day and stays "page".
 */
export function NavLinks() {
  const t = useTranslations("nav");
  const pathname = usePathname() ?? "";
  const fromUrl = areaFromPathname(pathname);
  const insideSettings = fromUrl === "settings" && pathname.replace(/\/+$/, "") !== areaHref("settings");
  const current = (area: NavArea) =>
    fromUrl === area ? (insideSettings ? "true" : "page") : undefined;
  return (
    <ul className="ui-nav__list">
      {navAreas.map((area) => (
        <li key={area}>
          <Link href={areaHref(area)} className={area === "meals" ? "ui-nav__link ui-area--meal" : "ui-nav__link"} aria-current={current(area)}>
            <Icon name={area} className="ui-nav__icon" />
            <span>{t(area)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
