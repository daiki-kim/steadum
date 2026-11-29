import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { areaHref } from "@/ui/shell/nav";
import { EmptyState } from "@/ui/states";

import "./not-found.css";

/**
 * The app's own "not found" screen (QA-2), in the request's language (the
 * profile's when signed in, else the `steadum_locale` cookie), instead of
 * Next's default English page. The root one answers URLs that match no route
 * and stands alone; `(app)/not-found.tsx` reuses it inside the app frame for
 * pages that call `notFound()` (an impossible date, …).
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
      <EmptyState
        title={t("heading")}
        description={t("body")}
        action={
          <Link className="ui-button ui-button--primary" href={areaHref("today")}>
            {t("home")}
          </Link>
        }
      />
    </section>
  );
}

export default function NotFound() {
  return (
    <main className="not-found-page">
      <NotFoundContent />
    </main>
  );
}
