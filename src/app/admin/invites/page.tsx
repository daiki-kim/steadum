import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { InvitesScreen } from "@/features/admin";

import { adminPageGate } from "../guard";

/** The title is told to the admin only (../guard.ts); without the check it would name the screen to anyone. */
export async function generateMetadata(): Promise<Metadata> {
  if ((await adminPageGate()) !== "admin") return {};
  const t = await getTranslations("admin.invites");
  return { title: `${t("title")} | Steadum` };
}

/** `/admin/invites` (spec 4.4, DESIGN-9): the invite links. */
export default function AdminInvitesPage() {
  return <InvitesScreen />;
}
