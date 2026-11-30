// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { catalogs } from "@/i18n/messages";

import { useStartedText } from "./start";

/**
 * When a session started (UI-1): the start-conflict question and the unnamed session in progress on the day
 * screen. 15:30 UTC on 11-28 is 00:30 on 11-29 in the owner's Asia/Tokyo, still 11-28 in UTC and in the host's
 * zone (America/Los_Angeles, 07:30), so a day taken from UTC or from the device reads 11-28.
 */
const STARTED = "2026-11-28T15:30:00.000Z";

/** The host's zone when this file loaded: every test that changes it must hand it back unchanged. */
const HOST_TZ_SET = "TZ" in process.env;
const HOST_TZ = process.env.TZ;
const PROBE = "2026-07-01T00:00:00Z";
const HOST_OFFSET = new Date(PROBE).getTimezoneOffset();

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
  beforeEach(() => {
    vi.stubEnv("TZ", "America/Los_Angeles");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("writes the owner's day in the full-date form, then the time (ja and en)", () => {
    expect(new Date(STARTED).getDate()).toBe(28); // the host zone really is behind the owner's
    expect(startedText("ja")).toBe("2026/11/29 0:30");
    expect(startedText("en")).toBe("2026/11/29 12:30 AM");
  });
});

describe("after the tests above", () => {
  it("leaves the system time zone as it found it (unset stays unset, not the string \"undefined\")", () => {
    expect("TZ" in process.env).toBe(HOST_TZ_SET);
    expect(process.env.TZ).toBe(HOST_TZ);
    expect(new Date(PROBE).getTimezoneOffset()).toBe(HOST_OFFSET);
  });
});
