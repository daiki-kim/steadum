import { getTranslations } from "next-intl/server";

import { MenuListScreen } from "@/features/menus";

export async function generateMetadata() {
  const t = await getTranslations("menus");
  return { title: `${t("title")} | Steadum` };
}

/** `/meals/menus` (spec 7.5): the menus with their totals; "Add to meals" logs to today in the user's time zone (read on the client, so it follows midnight). */
export default function Page() {
  return <MenuListScreen />;
}
