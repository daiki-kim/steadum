import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { AdminScreen } from "@/features/admin";

import { adminPageGate } from "./guard";

/** The title is told to the admin only (./guard.ts); without the check it would name the screen to anyone. */
export async function generateMetadata(): Promise<Metadata> {
  if ((await adminPageGate()) !== "admin") return {};
  const t = await getTranslations("admin");
  return { title: `${t("title")} | Steadum` };
}

/** `/admin` (spec 4.4, 12.1): invite links and the allowlist. */
export default function AdminPage() {
  return <AdminScreen />;
}
