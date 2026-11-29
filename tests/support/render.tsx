import { render, type RenderOptions } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement, ReactNode } from "react";

import { catalogs } from "@/i18n/messages";

/** Renders `ui` inside the same intl provider the app uses. */
export function renderWithIntl(ui: ReactElement, { locale = "ja", ...options }: { locale?: "ja" | "en" } & RenderOptions = {}) {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={catalogs[locale]} timeZone="Asia/Tokyo">
        {children}
      </NextIntlClientProvider>
    );
  }
  return render(ui, { wrapper: Wrapper, ...options });
}
