// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useOwnerToday } from "./use-owner-today";

// 2026-11-20 23:59:30 in Asia/Tokyo (14:59:30Z); the owner's day turns at 15:00Z.
const BEFORE_MIDNIGHT = new Date("2026-11-20T14:59:30Z");
// A server today that is not the browser's, so the test sees which one is used.
const SERVER_TODAY = "2026-11-18";

function wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="ja" messages={{}} timeZone="Asia/Tokyo">
      {children}
    </NextIntlClientProvider>
  );
}

describe("useOwnerToday", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(BEFORE_MIDNIGHT);
  });
  afterEach(() => vi.useRealTimers());

  it("renders the server's today on the server (hydration matches the markup)", () => {
    function Probe() {
      return <>{useOwnerToday(SERVER_TODAY)}</>;
    }
    expect(renderToString(wrapper({ children: <Probe /> }))).toBe(SERVER_TODAY);
  });

  it("is today in the owner's time zone on the client", () => {
    const { result } = renderHook(() => useOwnerToday(SERVER_TODAY), { wrapper });
    expect(result.current).toBe("2026-11-20");
  });

  it("moves to the new day once a minute passes midnight", () => {
    const { result } = renderHook(() => useOwnerToday(SERVER_TODAY), { wrapper });
    act(() => {
      vi.advanceTimersByTime(29_000);
    });
    expect(result.current).toBe("2026-11-20");
    act(() => {
      vi.advanceTimersByTime(31_000);
    });
    expect(result.current).toBe("2026-11-21");
  });

  it.each([
    ["the tab comes back to the front", () => document.dispatchEvent(new Event("visibilitychange"))],
    ["the window regains focus", () => window.dispatchEvent(new Event("focus"))],
  ])("re-reads the clock when %s (no minute tick needed)", (_, fire) => {
    const { result } = renderHook(() => useOwnerToday(SERVER_TODAY), { wrapper });
    // The clock jumps (a sleeping laptop) without the minute timer firing.
    vi.setSystemTime(new Date("2026-11-21T03:00:00Z"));
    expect(result.current).toBe("2026-11-20");
    act(fire);
    expect(result.current).toBe("2026-11-21");
  });

  it("stays on the day it showed while held, and follows once released", () => {
    const { result, rerender } = renderHook(({ hold }) => useOwnerToday(SERVER_TODAY, { hold }), { wrapper, initialProps: { hold: true } });
    expect(result.current).toBe("2026-11-20");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe("2026-11-20");
    rerender({ hold: false });
    expect(result.current).toBe("2026-11-21");
  });

  it("uses the profile's time zone", () => {
    function en({ children }: { children: ReactNode }) {
      return (
        <NextIntlClientProvider locale="en" messages={{}} timeZone="America/Los_Angeles">
          {children}
        </NextIntlClientProvider>
      );
    }
    const { result } = renderHook(() => useOwnerToday(SERVER_TODAY), { wrapper: en });
    expect(result.current).toBe("2026-11-20");
    vi.setSystemTime(new Date("2026-11-21T07:59:00Z"));
    act(() => window.dispatchEvent(new Event("focus")));
    expect(result.current).toBe("2026-11-20");
    vi.setSystemTime(new Date("2026-11-21T08:00:00Z"));
    act(() => window.dispatchEvent(new Event("focus")));
    expect(result.current).toBe("2026-11-21");
  });

  it("without a server today starts from the clock", () => {
    const { result } = renderHook(() => useOwnerToday(), { wrapper });
    expect(result.current).toBe("2026-11-20");
  });
});
