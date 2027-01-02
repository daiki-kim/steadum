import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { NewNewsScreen } from "@/features/admin";

import { adminPageGate } from "../../guard";

/** The title is told to the admin only (../../guard.ts); without the check it would name the screen to anyone. */
export async function generateMetadata(): Promise<Metadata> {
  if ((await adminPageGate()) !== "admin") return {};
  const t = await getTranslations("admin.news");
  return { title: `${t("newTitle")} | Steadum` };
}

/** `/admin/news/new` (spec 4.4, DESIGN-9): write a news item. */
export default function AdminNewNewsPage() {
  return <NewNewsScreen />;
}
