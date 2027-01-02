import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import type { ReactNode } from "react";

import { AdminAreaNav } from "@/features/admin";

import { AppFrame } from "../(app)/app-frame";
import { adminPageGate } from "./guard";

/**
 * `/admin/**`, the admin console (DESIGN-9): the admin only (./guard.ts), inside the same app
 * frame as the five areas with no area current (the console link in the chrome is), its own
 * area navigation above every section. The root layout leaves the console's words out of every
 * page's client catalog; only this layout, which the gate shows to the admin alone, hands them over.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await adminPageGate();
  return (
    <AppFrame inAdminConsole>
      <NextIntlClientProvider messages={await getMessages()}>
        <AdminAreaNav />
        {children}
      </NextIntlClientProvider>
    </AppFrame>
  );
}
