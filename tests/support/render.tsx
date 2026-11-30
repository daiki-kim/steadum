import { render, type RenderOptions } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement, ReactNode } from "react";

import { catalogs } from "@/i18n/messages";

/** Renders `ui` inside the same intl provider the app uses; `timeZone` is the owner's zone (the profile's). */
export function renderWithIntl(
  ui: ReactElement,
  { locale = "ja", timeZone = "Asia/Tokyo", ...options }: { locale?: "ja" | "en"; timeZone?: string } & RenderOptions = {},
) {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={catalogs[locale]} timeZone={timeZone}>
        {children}
      </NextIntlClientProvider>
    );
  }
  return render(ui, { wrapper: Wrapper, ...options });
}
