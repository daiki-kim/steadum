"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { useRefusedChanges } from "@/client/use-save-field";
import { Page } from "@/ui";
import { PageError } from "@/ui/save";

import "./settings.css";

/** The profile's refused changes (they belong to no one field), in the frame's notices. */
function ProfileRefusedChanges() {
  const refused = useRefusedChanges("profile.");
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

export type SettingsCategoryPageProps = {
  /** The row's name on the Settings list. */
  title: ReactNode;
  /** The page edits the profile: its refused changes show in the notices (DESIGN-6). */
  profile?: boolean;
  children: ReactNode;
};

/**
 * A Settings category page (DESIGN-6): the page frame in the one-column form layout, with the back link
 * 「設定へ戻る」 to the list on every viewport.
 */
export function SettingsCategoryPage({ title, profile = false, children }: SettingsCategoryPageProps) {
  const t = useTranslations("legal");
  return (
    <Page layout="form" back={{ href: "/settings", label: t("backToSettings") }} title={title} notices={profile ? <ProfileRefusedChanges /> : undefined}>
      {children}
    </Page>
  );
}
