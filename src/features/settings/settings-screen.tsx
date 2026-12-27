"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { apiFetch } from "@/client/api";
import { useRefusedChanges } from "@/client/use-save-field";
import { PolicyLinks } from "@/features/legal";
import type { Profile, TimeZoneChoice } from "@/shared/profile";
import { Card, Loading, Unavailable } from "@/ui";
import { PageError } from "@/ui/save";

import { AccountSection } from "./account-section";
import { DeleteAccountSection } from "./delete-account-section";
import { ExportSection } from "./export-section";
import { MetabolismSection } from "./metabolism-section";
import {
  ActivityFactorField,
  BirthDateField,
  BmrSexField,
  HeightField,
  LanguageField,
  PROFILE_QUERY,
  TimeZoneField,
} from "./profile-fields";

import "./settings.css";

export type SettingsScreenProps = {
  /** The server's offered zones (the API accepts only these), with offsets. */
  timeZones: readonly TimeZoneChoice[];
  /** Today (YYYY-MM-DD) in the request's (the profile's) time zone: the server render and hydration show it. */
  today: string;
  /** For the withdrawal's re-authentication (B-051): Google, or development login. */
  googleClientId?: string | null;
  devLogin?: boolean;
  /** The 管理 card (spec 12.1), rendered by the server page for the admin only. */
  adminEntry?: ReactNode;
  /** The card that shows the first-run intro again (spec 4.5, 12.1), from the onboarding feature. */
  onboardingEntry?: ReactNode;
};

function RefusedChanges() {
  const refused = useRefusedChanges("profile.");
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

/**
 * Settings (spec 4.3, 12.1): each profile field saves on its own (autosave) with
 * its save state next to it (DESIGN.md States). The BMR/TDEE reference (B-032)
 * follows the body card and recalculates from its fields as they save; export
 * and withdrawal (B-050/B-051) go after the account card.
 */
export function SettingsScreen({ timeZones, today, googleClientId = null, devLogin = false, adminEntry = null, onboardingEntry = null }: SettingsScreenProps) {
  const t = useTranslations();
  const profile = useQuery({
    queryKey: PROFILE_QUERY,
    queryFn: async () => (await apiFetch<Profile>({ method: "GET", path: "/api/v1/profile" })).data,
  });

  let body;
  if (profile.isPending) {
    body = (
      <Card>
        <Loading />
      </Card>
    );
  } else if (profile.isError) {
    body = (
      <Card>
        <Unavailable onRetry={() => void profile.refetch()} />
      </Card>
    );
  } else {
    const data = profile.data;
    body = (
      <>
        <Card title={t("pages.settings.display")} region>
          <LanguageField profile={data} />
          <TimeZoneField profile={data} choices={timeZones} today={today} />
        </Card>
        <Card title={t("settings.body")} region>
          <p className="ui-field__hint">{t("settings.bodyHint")}</p>
          <div className="settings-grid">
            <HeightField profile={data} />
            <BirthDateField profile={data} />
            <BmrSexField profile={data} />
            <ActivityFactorField profile={data} />
          </div>
        </Card>
        <MetabolismSection profile={data} />
      </>
    );
  }

  return (
    <>
      <h1 className="ui-page-title">{t("pages.settings.title")}</h1>
      <RefusedChanges />
      <div className="settings-layout">
        {body}
        <AccountSection />
        {onboardingEntry}
        <ExportSection />
        <DeleteAccountSection googleClientId={googleClientId} devLogin={devLogin} />
        {adminEntry}
      </div>
      <p className="settings-privacy">{t("settings.privacy")}</p>
      <PolicyLinks align="start" />
    </>
  );
}
