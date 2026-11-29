"use client";

import { useTranslations } from "next-intl";

import { Unavailable } from "@/ui/states";

import "./session-unavailable.css";

/**
 * Shown instead of the app when the session could not be checked (the
 * database is unreachable): a page-level error with a retry (spec 13), rather
 * than a bare 500 or a misleading trip to /login. The page did reach the
 * server, so it says the server is at fault, not the connection (QA-4).
 */
export function SessionUnavailable() {
  const t = useTranslations("serverError");
  return (
    <main className="session-unavailable">
      <Unavailable description={t("body")} onRetry={() => window.location.reload()} />
    </main>
  );
}
