import Link from "next/link";
import { useTranslations } from "next-intl";

import "./legal.css";

export type PolicyDocumentKind = "privacy" | "terms";

/** Where each policy page lives: outside the five app areas, so it opens without a session (src/proxy.ts). */
export const POLICY_HREF: Record<PolicyDocumentKind, string> = { privacy: "/privacy", terms: "/terms" };

export type PolicyLinksProps = {
  /** The page this nav is on: its link is marked `aria-current="page"`. */
  current?: PolicyDocumentKind;
  /** `center` at the foot of the login card and on the policy pages, `start` at the end of Settings. */
  align?: "center" | "start";
};

/**
 * The links to the privacy policy and the terms (spec 15, 12.1, INV-4), on the
 * login screen, in Settings and on both pages. A small labelled nav of text
 * links: secondary, not a move inside the screen's task (copy rule 4).
 * Works in server and client components (no server-only import).
 */
export function PolicyLinks({ current, align = "center" }: PolicyLinksProps) {
  const t = useTranslations("legal.links");
  return (
    <nav className={`legal-links legal-links--${align}`} aria-label={t("label")}>
      <Link href={POLICY_HREF.privacy} aria-current={current === "privacy" ? "page" : undefined}>
        {t("privacy")}
      </Link>
      <Link href={POLICY_HREF.terms} aria-current={current === "terms" ? "page" : undefined}>
        {t("terms")}
      </Link>
    </nav>
  );
}
