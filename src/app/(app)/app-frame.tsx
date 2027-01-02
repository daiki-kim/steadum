import { redirect } from "next/navigation";
import { getTimeZone, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

import { AppDataProvider } from "@/client/provider";
import { UnsentChangesIndicator } from "@/client/unsent-changes-indicator";
import { AreaHint, OnboardingGate, type IntroData } from "@/features/onboarding";
import { getPageSession, isAdminEmail } from "@/server/auth";
import { loginPathFor } from "@/server/auth/page-session";
import { getDb } from "@/server/db/client";
import { safeError } from "@/server/http";
import { unreadCount } from "@/server/news";
import { readOnboarding } from "@/server/onboarding";
import type { OnboardingView } from "@/shared/onboarding";
import { timeZoneChoices } from "@/shared/profile";
import { todayIn } from "@/shared/time";
import { FrameNoticeProvider } from "@/ui";
import { AppShell, type ChromeEntry } from "@/ui/shell/app-shell";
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
 * The admin console link (DESIGN-9, spec 4.4): built here, from the session,
 * for the admin alone, with its word read on the server (the `admin` catalog
 * never reaches another client), so no one else's page carries any of it.
 * `inAdminConsole`: the console's layout marks the link current.
 *
 * The news bell's unread count (DESIGN-9, NEWS-3) is read here too, so the dot
 * is right at first paint; a failed read is no count (no dot, the bell reads it
 * again itself), never an error page. Not read while the intro is shown: the
 * intro has no chrome.
 *
 * First-run onboarding (spec 4.5, ONB-2): the user's stored state is read on
 * every load. While the intro is pending it is shown in place of the app
 * (`OnboardingGate`), and each area shows its first-visit hint in the
 * screen's notices, under its title row, until it is dismissed (`AreaHint`
 * through `FrameNoticeProvider`).
 */
export async function AppFrame({ children, inAdminConsole = false }: { children: ReactNode; inAdminConsole?: boolean }) {
  const session = await getPageSession();
  if (session.state === "unavailable") return <SessionUnavailable />;
  if (session.state !== "active") redirect(loginPathFor(session));
  let onboarding: OnboardingView;
  // The bell's count is read beside the onboarding state (one round trip, not two); never rejects.
  const newsRead = readNewsUnread(session.userId);
  try {
    onboarding = await readOnboarding(getDb(), session.userId);
  } catch (error) {
    console.error("[onboarding] state lookup failed", safeError(error));
    return <SessionUnavailable />;
  }
  // The profile step's zone list and today, only while the intro is to be shown.
  const intro: IntroData | null = onboarding.introPending ? { timeZones: timeZoneChoices(), today: todayIn(await getTimeZone()) } : null;
  let adminEntry: ChromeEntry | null = null;
  if (isAdminEmail(session.email)) {
    const t = await getTranslations("admin");
    adminEntry = { href: "/admin", label: t("entry"), current: inAdminConsole };
  }
  const unread = await newsRead;
  const newsUnread = intro ? null : unread;
  return (
    <AppDataProvider key={session.userId} owner={session.userId}>
      <ToastProvider>
        <OnboardingGate view={onboarding} intro={intro}>
          <AppShell adminEntry={adminEntry} newsUnread={newsUnread}>
            <UnsentChangesIndicator />
            <FrameNoticeProvider notice={<AreaHint />}>{children}</FrameNoticeProvider>
          </AppShell>
        </OnboardingGate>
      </ToastProvider>
    </AppDataProvider>
  );
}

/** The unread news count for the bell's first paint, or `null` when it cannot be read (never rejects). */
export async function readNewsUnread(userId: string): Promise<number | null> {
  try {
    return await getDb().transaction((tx) => unreadCount(tx, userId, new Date()));
  } catch (error) {
    console.error("[news] unread count lookup failed", safeError(error));
    return null;
  }
}
