"use client";

import { useTranslations } from "next-intl";

import { AreaNav } from "@/ui";

/** The admin console's own navigation (DESIGN-9), the shared area nav above every section: 招待 / 許可リスト / お知らせ. */
export function AdminAreaNav() {
  const t = useTranslations("admin.nav");
  return (
    <AreaNav
      label={t("label")}
      sections={[
        { href: "/admin/invites", label: t("invites") },
        { href: "/admin/allowlist", label: t("allowlist") },
        { href: "/admin/news", label: t("news") },
      ]}
    />
  );
}
