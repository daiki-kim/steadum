import { useTranslations } from "next-intl";

import { ListRow } from "@/ui";

import { ADMIN_HREF } from "./model";

/** Settings' 管理 row (spec 12.1, DESIGN-6): rendered for the admin only, so no one else's page carries the address. */
export function AdminRow() {
  const t = useTranslations("admin");
  return <ListRow title={t("title")} href={ADMIN_HREF} chevron />;
}
