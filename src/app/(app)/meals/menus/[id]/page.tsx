import { getTranslations } from "next-intl/server";

import { MenuDetailScreen } from "@/features/menus";

export async function generateMetadata() {
  const t = await getTranslations("menus");
  return { title: `${t("detail.title")} | Steadum` };
}

/**
 * `/meals/menus/[id]`: edit, add to today's meals, archive (spec 7.5). The id
 * is checked by the API (a malformed, unknown or another user's id is the same
 * 404), so the screen shows "not found" for all.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MenuDetailScreen id={id} />;
}
