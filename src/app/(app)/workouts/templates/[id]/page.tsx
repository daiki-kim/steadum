import { getTranslations } from "next-intl/server";

import { TemplateDetailScreen } from "@/features/templates";

export async function generateMetadata() {
  const t = await getTranslations("templates");
  return { title: `${t("detail.title")} | Steadum` };
}

/**
 * `/workouts/templates/[id]`: edit, archive, restore (spec 6.3). The id is
 * checked by the API (a malformed, unknown or another user's id is the same
 * 404), so the screen shows "not found" for all.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TemplateDetailScreen id={id} />;
}
