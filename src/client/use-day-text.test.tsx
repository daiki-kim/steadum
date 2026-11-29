// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { useDayText } from "./use-day-text";

function wrapperFor(locale: "ja" | "en", timeZone: string) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={{}} timeZone={timeZone}>
        {children}
      </NextIntlClientProvider>
    );
  };
}

describe("useDayText", () => {
  it("writes a calendar day as 2026/03/12(木) / 2026/03/12 (Thu) in the UI language (UX-6)", () => {
    const ja = renderHook(() => useDayText(), { wrapper: wrapperFor("ja", "Asia/Tokyo") });
    expect(ja.result.current("2026-03-12")).toBe("2026/03/12(木)");
    const en = renderHook(() => useDayText(), { wrapper: wrapperFor("en", "Asia/Tokyo") });
    expect(en.result.current("2026-03-12")).toBe("2026/03/12 (Thu)");
  });

  it("keeps the day itself in any owner time zone (the day is not an instant)", () => {
    const west = renderHook(() => useDayText(), { wrapper: wrapperFor("en", "America/Los_Angeles") });
    expect(west.result.current("2026-03-12")).toBe("2026/03/12 (Thu)");
    const east = renderHook(() => useDayText(), { wrapper: wrapperFor("ja", "Pacific/Kiritimati") });
    expect(east.result.current("2026-03-12")).toBe("2026/03/12(木)");
  });
});
