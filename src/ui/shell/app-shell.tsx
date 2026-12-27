import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { BrandHome } from "./brand-home";
import type { NavArea } from "./nav";
import { NavLinks } from "./nav-links";

/**
 * The frame of the five authenticated areas (DESIGN.md Layout): a top bar and a
 * bottom navigation below 1024px, a sidebar from 1024px. Both navigations are
 * rendered and CSS shows one, so the server markup never depends on the
 * viewport. Used by `src/app/(app)/layout.tsx`, which stays mounted across the
 * five routes so only `children` changes on navigation. `currentArea` marks
 * the area a screen outside the five belongs to (`aria-current="true"`).
 */
export function AppShell({ children, currentArea }: { children: ReactNode; currentArea?: NavArea }) {
  const t = useTranslations("nav");
  return (
    <div className="ui-shell">
      <a className="ui-skip-link" href="#main">
        {t("skipToContent")}
      </a>
      <aside className="ui-sidebar">
        <BrandHome tagline />
        <nav aria-label={t("sidebarLabel")}>
          <NavLinks currentArea={currentArea} />
        </nav>
      </aside>
      <div>
        <header className="ui-mobile-header">
          <BrandHome />
        </header>
        <main id="main" className="ui-main" tabIndex={-1}>
          {children}
        </main>
      </div>
      <nav className="ui-bottom-nav" aria-label={t("bottomLabel")}>
        <NavLinks currentArea={currentArea} />
      </nav>
    </div>
  );
}
