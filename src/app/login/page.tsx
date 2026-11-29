import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { devLoginEnabled, getPageSession, googleClientId } from "@/server/auth";
import { areaHref } from "@/ui/shell/nav";

import { LoginPanel } from "./login-panel";
import "./login.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("login");
  return { title: `${t("title")} | Steadum` };
}

/**
 * The only unauthenticated screen. The Google client id and the development
 * sign-in flag are read from the environment per request and handed down, so
 * the same build serves every environment (B-070).
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Opens even when the database is down: an unchecked session counts as none
  // (signing in then reports the outage).
  const [session, params] = await Promise.all([getPageSession(), searchParams]);
  if (session.state === "active") redirect(areaHref("today"));
  return (
    <main className="login-page">
      <LoginPanel googleClientId={googleClientId() ?? null} devLogin={devLoginEnabled()} reason={params.reason === "expired" || params.reason === "deleted" ? params.reason : null} />
    </main>
  );
}
