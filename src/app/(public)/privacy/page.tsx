import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PolicyDocument } from "@/features/legal";
import { getPageSession } from "@/server/auth";
import { policyContactEmail, policyEffectiveDate } from "@/server/config/policy";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("legal");
  return { title: `${t("privacy.title")} | Steadum` };
}

/**
 * The privacy policy (spec 15, INV-4): readable without a session (not one of the
 * app areas the proxy guards). A live session only changes the way back.
 * When the session cannot be checked (database down), it counts as none and
 * the page still opens. The contact address and the effective date come from
 * the environment per request (BETA-1).
 */
export default async function PrivacyPage() {
  const session = await getPageSession();
  return (
    <PolicyDocument
      doc="privacy"
      back={session.state === "active" ? "settings" : "login"}
      contactEmail={policyContactEmail()}
      effectiveDate={policyEffectiveDate()}
    />
  );
}
