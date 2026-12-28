import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { BrandRow } from "@/features/legal";
import { areaHref } from "@/ui/shell/nav";

import "./not-found.css";

/**
 * The app's own "not found" screen (QA-2), in the request's language (the
 * profile's when signed in, else the `steadum_locale` cookie), instead of
 * Next's default English page. The root one answers URLs that match no route
 * and stands alone, under the policy pages' logo row; `(app)/not-found.tsx`
 * reuses the content inside the app frame for pages that call `notFound()`
 * (an impossible date, …). One heading: the title, then one line and the way
 * home (FIX-30: no second heading saying the same).
 *
 * Home is Today (spec 3.3); signed out, `/today` sends the visitor to `/login`.
 */
export async function NotFoundContent() {
  const t = await getTranslations("notFound");
  return (
    <section className="not-found" aria-labelledby="not-found-title">
      <h1 id="not-found-title" className="ui-page-title">
        {t("title")}
      </h1>
      <p className="not-found__body">{t("body")}</p>
      <Link className="ui-button ui-button--primary" href={areaHref("today")}>
        {t("home")}
      </Link>
    </section>
  );
}

export default function NotFound() {
  return (
    <div className="not-found-page">
      <div className="not-found-page__column">
        <BrandRow />
      </div>
      <main className="not-found-page__main">
        <NotFoundContent />
      </main>
    </div>
  );
}
