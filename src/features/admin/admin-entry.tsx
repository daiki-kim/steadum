import Link from "next/link";
import { useTranslations } from "next-intl";

import { Card } from "@/ui";

import { ADMIN_HREF } from "./model";

/** Settings' 管理 card (spec 12.1): rendered for the admin only, so no one else's page carries the address. */
export function AdminEntry() {
  const t = useTranslations("admin");
  return (
    <Card title={t("title")} region>
      <div>
        <Link className="ui-button ui-button--secondary" href={ADMIN_HREF}>
          {t("entry")}
        </Link>
      </div>
    </Card>
  );
}
