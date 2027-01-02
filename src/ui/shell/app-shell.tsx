import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Icon } from "../icons";
import { BrandHome } from "./brand-home";
import { NavLinks } from "./nav-links";

/**
 * A link of the chrome outside the five areas (DESIGN-9): the admin console now, the news bell
 * with NEWS-3. `current`: the screen on view is inside it (`aria-current="true"`).
 */
export type ChromeEntry = { href: string; label: string; current: boolean };

/**
 * The frame of the five authenticated areas (DESIGN.md Layout): a top bar and a
 * bottom navigation below 1024px, a sidebar from 1024px. Both navigations are
 * rendered and CSS shows one, so the server markup never depends on the
 * viewport. Used by `src/app/(app)/layout.tsx`, which stays mounted across the
 * five routes so only `children` changes on navigation.
 *
 * Outside the five areas (DESIGN-9): the top bar's right group holds 44px icon
 * links (the admin console link, then the news bell at the right end), and the
 * sidebar ends in a foot block of rows (お知らせ, then 管理). `adminEntry` is
 * given by the server for the admin alone, so no one else's markup, payload or
 * script carries the console's address or name (spec 4.4).
 */
export function AppShell({ children, adminEntry = null }: { children: ReactNode; adminEntry?: ChromeEntry | null }) {
  const t = useTranslations("nav");
  // The sidebar foot's rows, in order. NEWS-3 puts the news row first.
  const footRows: ReactNode[] = [];
  if (adminEntry) {
    footRows.push(
      <li key="admin">
        <Link href={adminEntry.href} className="ui-nav__link ui-nav__link--quiet" aria-current={adminEntry.current ? "true" : undefined}>
          <Icon name="shield" className="ui-nav__icon" />
          <span>{adminEntry.label}</span>
        </Link>
      </li>,
    );
  }
  return (
    <div className="ui-shell">
      <a className="ui-skip-link" href="#main">
        {t("skipToContent")}
      </a>
      <aside className="ui-sidebar">
        <BrandHome tagline />
        <nav aria-label={t("sidebarLabel")}>
          <NavLinks />
        </nav>
        {footRows.length > 0 ? (
          <div className="ui-sidebar__foot">
            <ul className="ui-nav__list">{footRows}</ul>
          </div>
        ) : null}
      </aside>
      <div>
        <header className="ui-mobile-header">
          <BrandHome />
          {/* The right group: the admin console link, then (NEWS-3) the news bell at the right end. */}
          <div className="ui-mobile-header__end">
            {adminEntry ? (
              <Link href={adminEntry.href} className="ui-chrome-nav__link" aria-label={adminEntry.label} aria-current={adminEntry.current ? "true" : undefined}>
                <Icon name="shield" className="ui-nav__icon" />
              </Link>
            ) : null}
          </div>
        </header>
        <main id="main" className="ui-main" tabIndex={-1}>
          {children}
        </main>
      </div>
      <nav className="ui-bottom-nav" aria-label={t("bottomLabel")}>
        <NavLinks />
      </nav>
    </div>
  );
}
