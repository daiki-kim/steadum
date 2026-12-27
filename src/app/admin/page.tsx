import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, getTranslations } from "next-intl/server";

import { AdminScreen } from "@/features/admin";

import { adminPageGate } from "./guard";

/** The title is told to the admin only (./guard.ts); without the check it would name the screen to anyone. */
export async function generateMetadata(): Promise<Metadata> {
  if ((await adminPageGate()) !== "admin") return {};
  const t = await getTranslations("admin");
  return { title: `${t("title")} | Steadum` };
}

/**
 * `/admin` (spec 4.4, 12.1): invite links and the allowlist. The root layout
 * leaves the admin screen's words out of every page's client catalog; only
 * this page, which the gate shows to the admin alone, hands them over.
 */
export default async function AdminPage() {
  return (
    <NextIntlClientProvider messages={await getMessages()}>
      <AdminScreen />
    </NextIntlClientProvider>
  );
}
