import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { EditNewsScreen } from "@/features/admin";

import { adminPageGate } from "../../guard";

/** The title is told to the admin only (../../guard.ts); without the check it would name the screen to anyone. */
export async function generateMetadata(): Promise<Metadata> {
  if ((await adminPageGate()) !== "admin") return {};
  const t = await getTranslations("admin.news");
  return { title: `${t("editTitle")} | Steadum` };
}

/**
 * `/admin/news/[id]` (spec 4.4, DESIGN-9): edit or delete one item. The id is checked by the API
 * (a malformed or unknown id is the same 404), so the screen shows "not found" for both.
 */
export default async function AdminEditNewsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EditNewsScreen id={id} />;
}
