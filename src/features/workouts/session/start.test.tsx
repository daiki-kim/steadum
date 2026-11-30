// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { catalogs } from "@/i18n/messages";

import { useStartedText } from "./start";

/**
 * When a session started (UI-1): the start-conflict question and the unnamed session in progress on the day
 * screen. 15:30 UTC on 11-28 is 00:30 on 11-29 in the owner's Asia/Tokyo, still 11-28 in UTC and in the host's
 * zone (America/Los_Angeles, 07:30), so a day taken from UTC or from the device reads 11-28.
 */
const STARTED = "2026-11-28T15:30:00.000Z";

function startedText(locale: "ja" | "en") {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={catalogs[locale]} timeZone="Asia/Tokyo">
        {children}
      </NextIntlClientProvider>
    );
  }
  return renderHook(() => useStartedText(), { wrapper: Wrapper }).result.current(STARTED);
}

describe("useStartedText", () => {
  const hostZone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "America/Los_Angeles";
  });
  afterEach(() => {
    process.env.TZ = hostZone;
  });

  it("writes the owner's day in the full-date form, then the time (ja and en)", () => {
    expect(new Date(STARTED).getDate()).toBe(28); // the host zone really is behind the owner's
    expect(startedText("ja")).toBe("2026/11/29 0:30");
    expect(startedText("en")).toBe("2026/11/29 12:30 AM");
  });
});
