"use client";

import { useTranslations } from "next-intl";

import { Card, ResourceView } from "@/ui";

import { MetabolismSection } from "./metabolism-section";
import { ActivityFactorField, BirthDateField, BmrSexField, HeightField } from "./profile-fields";
import { useProfileQuery } from "./profile-query";
import { SettingsCategoryPage } from "./settings-page";

/**
 * `/settings/metabolism` (spec 10, 12.1, 17.3, DESIGN-6): the result first, then the four inputs it needs,
 * each saved as it changes; the result follows every save.
 */
export function MetabolismSettings() {
  const t = useTranslations();
  const profile = useProfileQuery();
  return (
    <SettingsCategoryPage title={t("metabolism.title")} profile>
      <ResourceView query={profile}>
        {(data) => (
          <>
            <MetabolismSection profile={data} />
            <Card className="settings-card" title={t("settings.body")} region>
              <HeightField profile={data} />
              <BirthDateField profile={data} />
              <BmrSexField profile={data} />
              <ActivityFactorField profile={data} />
            </Card>
          </>
        )}
      </ResourceView>
    </SettingsCategoryPage>
  );
}
