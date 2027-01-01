"use client";

import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { apiFetch } from "@/client/api";
import { PolicyLinks } from "@/features/legal";
import { Card, List, ListRow, Page } from "@/ui";

import { SESSION_QUERY } from "./account-section";
import { fetchLatestBody, latestBodyKey, metabolismOf } from "./metabolism-section";
import { useProfileQuery } from "./profile-query";

import "./settings.css";

export type SettingsIndexProps = {
  /** The 管理 row (spec 12.1), rendered by the server page for the admin only: its own card. */
  adminRow?: ReactNode;
};

/** A value line: a no-break space that keeps the row's height while its read is on its way, nothing once it failed. */
function valueLine(pending: boolean, value: string | null): ReactNode {
  if (value !== null) return value;
  return pending ? "\u{a0}" : undefined;
}

/**
 * `/settings` (spec 4.3, 12.1, DESIGN-6): the categories as rows in three untitled cards, each row one link
 * to its page with the current value under its name; then the §15 privacy line and the policy links.
 */
export function SettingsIndex({ adminRow = null }: SettingsIndexProps) {
  const t = useTranslations();
  const format = useFormatter();
  const profile = useProfileQuery();
  const latest = useQuery({ queryKey: latestBodyKey, queryFn: fetchLatestBody });
  const session = useQuery({
    queryKey: SESSION_QUERY,
    queryFn: async () => (await apiFetch<{ user: { id: string; email: string } }>({ method: "GET", path: "/api/v1/auth/session" })).data.user,
  });

  const locale = profile.data ? t("settings.categories.localeValue", { language: t(`languages.${profile.data.locale}`), zone: profile.data.timezone }) : null;
  let metabolism: string | null = null;
  if (profile.data && latest.data) {
    const result = metabolismOf(profile.data, latest.data);
    const value = (kcal: number) => format.number(kcal, { maximumFractionDigits: 0 });
    metabolism =
      result.tdee !== null
        ? t("settings.categories.metabolismTdee", { value: value(result.tdee) })
        : result.bmr !== null
          ? t("settings.categories.metabolismBmr", { value: value(result.bmr) })
          : t("settings.categories.metabolismNone");
  }
  const metabolismPending = (profile.isPending || latest.isPending) && !profile.isError && !latest.isError;

  return (
    <Page layout="form" title={t("pages.settings.title")}>
      <Card>
        <List>
          <ListRow title={t("settings.categories.locale")} meta={valueLine(profile.isPending, locale)} href="/settings/locale" chevron />
          <ListRow title={t("metabolism.title")} meta={valueLine(metabolismPending, metabolism)} href="/settings/metabolism" chevron />
          <ListRow title={t("onboarding.replay.title")} href="/settings/guide" chevron />
        </List>
      </Card>
      <Card>
        <List>
          <ListRow title={t("settings.account")} meta={valueLine(session.isPending, session.data?.email ?? null)} href="/settings/account" chevron />
          <ListRow title={t("dataExport.title")} href="/settings/export" chevron />
          <ListRow title={t("accountDeletion.title")} href="/settings/delete-account" chevron />
        </List>
      </Card>
      {adminRow ? (
        <Card>
          <List>{adminRow}</List>
        </Card>
      ) : null}
      <div>
        <p className="settings-privacy">{t("settings.privacy")}</p>
        <PolicyLinks align="start" />
      </div>
    </Page>
  );
}
