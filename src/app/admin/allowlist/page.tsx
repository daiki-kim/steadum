import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { AllowlistScreen } from "@/features/admin";

import { adminPageGate } from "../guard";

/** The title is told to the admin only (../guard.ts); without the check it would name the screen to anyone. */
export async function generateMetadata(): Promise<Metadata> {
  if ((await adminPageGate()) !== "admin") return {};
  const t = await getTranslations("admin.allowlist");
  return { title: `${t("title")} | Steadum` };
}

/** `/admin/allowlist` (spec 4.4, DESIGN-9): the accounts that may sign in. */
export default function AdminAllowlistPage() {
  return <AllowlistScreen />;
}
