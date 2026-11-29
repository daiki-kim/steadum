import Link from "next/link";
import { useTranslations } from "next-intl";

import { Logo } from "../logo/logo";
import { areaHref } from "./nav";

/**
 * The logo is the way back to Today. It points at `/today` directly rather than
 * `/`, which would only redirect there. Its accessible name keeps the visible
 * word "Steadum" so speech input can reach it (WCAG 2.5.3); the mark itself is
 * decorative.
 */
export function BrandHome({ tagline = false }: { tagline?: boolean }) {
  const t = useTranslations("nav");
  return (
    <Link href={areaHref("today")} className="ui-brand" aria-label={t("homeLabel")}>
      <Logo size={tagline ? 28 : 24} caption={tagline ? t("tagline") : undefined} />
    </Link>
  );
}
