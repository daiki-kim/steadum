"use client";

import { useTranslations } from "next-intl";

import type { TimeZoneChoice } from "@/shared/profile";
import { Card, ResourceView } from "@/ui";

import { LanguageField, TimeZoneField } from "./profile-fields";
import { useProfileQuery } from "./profile-query";
import { SettingsCategoryPage } from "./settings-page";

export type LocaleSettingsProps = {
  /** The server's offered zones (the API accepts only these), with offsets. */
  timeZones: readonly TimeZoneChoice[];
  /** Today (YYYY-MM-DD) in the request's (the profile's) time zone: the server render and hydration show it. */
  today: string;
};

/** `/settings/locale` (spec 12.1, DESIGN-6): the language and the time zone, each saved as it changes. */
export function LocaleSettings({ timeZones, today }: LocaleSettingsProps) {
  const t = useTranslations("settings");
  const profile = useProfileQuery();
  return (
    <SettingsCategoryPage title={t("categories.locale")} profile>
      <ResourceView query={profile}>
        {(data) => (
          <Card className="settings-card">
            <LanguageField profile={data} />
            <TimeZoneField profile={data} choices={timeZones} today={today} />
          </Card>
        )}
      </ResourceView>
    </SettingsCategoryPage>
  );
}
