import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AppDataProvider } from "@/client/provider";
import { UnsentChangesIndicator } from "@/client/unsent-changes-indicator";
import { getPageSession } from "@/server/auth";
import { loginPathFor } from "@/server/auth/page-session";
import { AppShell } from "@/ui/shell/app-shell";
import type { NavArea } from "@/ui/shell/nav";
import { ToastProvider } from "@/ui/toast";

import { SessionUnavailable } from "./session-unavailable";

/**
 * Shared by the five authenticated areas. App Router keeps this layout mounted
 * across them, so moving between areas swaps `children` only, and a toast
 * survives the navigation.
 *
 * Auth guard (B-004): only a live session renders the app. No cookie → `/login`
 * (src/proxy.ts already redirects that case); an expired or revoked session →
 * `/login?reason=expired`, which asks to sign in again. When the session cannot
 * be checked at all (database unreachable), a page-level connection error with
 * a retry is shown instead (spec 13).
 *
 * `AppDataProvider` holds the one app-wide mutation queue (src/client), stored
 * per signed-in user and remounted when the user changes, so one account never
 * sees or resends another's unsent input. The unsent notice above every screen
 * reads it (spec 5.2).
 *
 * `currentArea`: the area a screen outside the five belongs to (the admin
 * screen, under Settings), marked current in the navigation.
 */
export async function AppFrame({ children, currentArea }: { children: ReactNode; currentArea?: NavArea }) {
  const session = await getPageSession();
  if (session.state === "unavailable") return <SessionUnavailable />;
  if (session.state !== "active") redirect(loginPathFor(session));
  return (
    <AppDataProvider key={session.userId} owner={session.userId}>
      <ToastProvider>
        <AppShell currentArea={currentArea}>
          <UnsentChangesIndicator />
          {children}
        </AppShell>
      </ToastProvider>
    </AppDataProvider>
  );
}
