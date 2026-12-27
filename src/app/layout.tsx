import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { PressFeedback } from "@/ui";

import "@/ui/styles/tokens.css";
import "@/ui/styles/components.css";

// DESIGN.md Tokens: the font of linear.app, Inter 4 variable (STYLE-2), for
// headlines, body and labels. The rsms build (inter-ui, OFL, version pinned in
// package.json) keeps the cv01/ss03/zero features and the opsz axis that the
// Google Fonts subsets drop. Served by this app through next/font/local: no
// network at build time and the same glyphs on every build, so visual
// snapshots stay stable. Features, weights and tracking are tokens in
// src/ui/styles/tokens.css; switching the typeface back is this file plus
// --font-body-stack there.
const bodyFont = localFont({
  src: "../../node_modules/inter-ui/variable-latin/InterVariable-subset.woff2",
  weight: "100 900",
  variable: "--font-body",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("app");
  return { title: t("title"), description: t("description") };
}

export const viewport: Viewport = {
  themeColor: "#0c0e11",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/**
 * `<html lang>` comes from the same locale as the copy (src/i18n/request.ts),
 * so a language change re-renders both together.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page renders per request: Next.js puts the per-request CSP nonce
  // (src/proxy.ts) on its scripts only during a dynamic render, and a page
  // prerendered at build time would ship scripts the policy blocks (SEC-4).
  await connection();
  const locale = await getLocale();
  // Every page's client gets the catalog but the admin screen's words (spec 4.4: nothing tells
  // anyone else the admin screen exists); the admin page adds them for its own screen.
  const clientMessages = Object.fromEntries(Object.entries(await getMessages()).filter(([namespace]) => namespace !== "admin"));
  return (
    <html lang={locale} className={bodyFont.variable}>
      <body>
        <PressFeedback />
        <NextIntlClientProvider messages={clientMessages}>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
