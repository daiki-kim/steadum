import { useTranslations } from "next-intl";

import { Badge } from "../parts";

/**
 * The beta label (BETA-1, spec 15: free while in beta, shown quietly): the
 * shared muted badge, in words, beside the wordmark in the app shell and on
 * the login card. Its word is a brand-level key (`brand.beta`), so shared UI
 * reads no feature's catalog (FIX-18). A visually hidden space comes first:
 * the wordmark and the label sit apart only by the row's gap, so without it
 * the brand reads as one word ("SteadumBeta").
 */
export function BetaLabel() {
  const t = useTranslations("brand");
  return (
    <>
      <span className="sr-only"> </span>
      <Badge className="ui-beta">{t("beta")}</Badge>
    </>
  );
}
