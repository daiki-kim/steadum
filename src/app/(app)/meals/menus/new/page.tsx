import { getTranslations } from "next-intl/server";

import { NewMenuScreen } from "@/features/menus";

export async function generateMetadata() {
  const t = await getTranslations("menus");
  return { title: `${t("newTitle")} | Steadum` };
}

/** `/meals/menus/new`: create a menu (spec 7.5). */
export default function Page() {
  return <NewMenuScreen />;
}
