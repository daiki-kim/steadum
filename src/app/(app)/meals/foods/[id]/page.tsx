import { getTranslations } from "next-intl/server";

import { FoodDetailScreen } from "@/features/foods";

export async function generateMetadata() {
  const t = await getTranslations("foods");
  return { title: `${t("detailTitle")} | Steadum` };
}

/**
 * `/meals/foods/[id]`: a common food read-only, an own one editable, with its
 * conversion candidates and archive (spec 7.1–7.3). The id is checked by the
 * API (a malformed, unknown or another user's id is the same 404), so the
 * screen shows "not found" for all.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FoodDetailScreen id={id} />;
}
