"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { Icon } from "../icons";
import { areaFromPathname, areaHref, navAreas } from "./nav";

/**
 * The five area links; the current one is read from the URL and marked with `aria-current`.
 * The meals item is a meal area (UX-8): when current, its text and bar are the meal accent.
 */
export function NavLinks() {
  const t = useTranslations("nav");
  const active = areaFromPathname(usePathname() ?? "");
  return (
    <ul className="ui-nav__list">
      {navAreas.map((area) => (
        <li key={area}>
          <Link href={areaHref(area)} className={area === "meals" ? "ui-nav__link ui-area--meal" : "ui-nav__link"} aria-current={active === area ? "page" : undefined}>
            <Icon name={area} className="ui-nav__icon" />
            <span>{t(area)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
