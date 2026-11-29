import { getTranslations } from "next-intl/server";

import { SessionScreen } from "@/features/workouts/session";

export async function generateMetadata() {
  const t = await getTranslations("workouts.session");
  return { title: `${t("title")} | Steadum` };
}

/**
 * `/workouts/sessions/[id]`: the session in progress, or a completed one to
 * view, correct or delete. The API checks the id (unknown and other users'
 * ids are the same 404), so the screen shows "not found" for all.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SessionScreen id={id} />;
}
