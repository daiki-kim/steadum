import { useTranslations } from "next-intl";

import { Badge } from "../parts";

/**
 * The beta label (BETA-1, spec 15: free while in beta, shown quietly): the
 * shared muted badge, in words, beside the wordmark in the app shell and on
 * the login card. Its word lives with the terms that define the beta
 * (`legal.beta`).
 */
export function BetaLabel() {
  const t = useTranslations("legal");
  return <Badge className="ui-beta">{t("beta")}</Badge>;
}
