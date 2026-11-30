import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDay, formatDayWithWeekday, spokenDay } from "./day-text";

/** The host's zone when this file loaded: every test that changes it must hand it back unchanged. */
const HOST_TZ_SET = "TZ" in process.env;
const HOST_TZ = process.env.TZ;
const PROBE = "2026-07-01T00:00:00Z";
const HOST_OFFSET = new Date(PROBE).getTimezoneOffset();

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("formatDayWithWeekday", () => {
  it("writes ja as 2026/11/29(日) and en as 2026/11/29 (Sun)", () => {
    expect(formatDayWithWeekday("2026-11-29", "ja")).toBe("2026/11/29(日)");
    expect(formatDayWithWeekday("2026-11-29", "en")).toBe("2026/11/29 (Sun)");
  });

  it("zero-pads the month and the day", () => {
    expect(formatDayWithWeekday("2026-03-05", "ja")).toBe("2026/03/05(木)");
    expect(formatDayWithWeekday("2026-03-05", "en")).toBe("2026/03/05 (Thu)");
  });

  it("names every weekday (a week from Sunday 2026-11-29)", () => {
    const week = ["29", "30"].map((d) => `2026-11-${d}`).concat(["01", "02", "03", "04", "05"].map((d) => `2026-12-${d}`));
    expect(week.map((d) => formatDayWithWeekday(d, "ja"))).toEqual([
      "2026/11/29(日)",
      "2026/11/30(月)",
      "2026/12/01(火)",
      "2026/12/02(水)",
      "2026/12/03(木)",
      "2026/12/04(金)",
      "2026/12/05(土)",
    ]);
    expect(week.map((d) => formatDayWithWeekday(d, "en").slice(-5))).toEqual(["(Sun)", "(Mon)", "(Tue)", "(Wed)", "(Thu)", "(Fri)", "(Sat)"]);
  });

  it("takes a full locale tag as its language", () => {
    expect(formatDayWithWeekday("2026-01-01", "en-US")).toBe("2026/01/01 (Thu)");
    expect(formatDayWithWeekday("2026-01-01", "ja-JP")).toBe("2026/01/01(木)");
  });

  it("keeps the day in any system time zone (the day is not an instant)", () => {
    for (const tz of ["Pacific/Kiritimati", "America/Los_Angeles"]) {
      vi.stubEnv("TZ", tz);
      expect(formatDayWithWeekday("2026-03-12", "ja")).toBe("2026/03/12(木)");
    }
  });
});

describe("formatDay", () => {
  it("writes the day year first in digits (the same in ja and en, never month-first, UI-1)", () => {
    expect(formatDay("2026-06-15")).toBe("2026/06/15");
  });

  it("zero-pads the month and the day", () => {
    expect(formatDay("2026-03-05")).toBe("2026/03/05");
    expect(formatDay("2026-12-31")).toBe("2026/12/31");
  });

  it("keeps the day in any system time zone (the day is not an instant)", () => {
    for (const tz of ["Pacific/Kiritimati", "America/Los_Angeles"]) {
      vi.stubEnv("TZ", tz);
      expect(formatDay("2026-03-12")).toBe("2026/03/12");
    }
  });
});

describe("spokenDay", () => {
  it("reads the day in words for a screen reader", () => {
    expect(spokenDay("2026-11-29", "ja")).toBe("2026年11月29日日曜日");
    expect(spokenDay("2026-11-29", "en")).toBe("Sunday, November 29, 2026");
  });
});

describe("the time zone tests above", () => {
  it("leaves the system time zone as it found it (unset stays unset, not the string \"undefined\")", () => {
    expect("TZ" in process.env).toBe(HOST_TZ_SET);
    expect(process.env.TZ).toBe(HOST_TZ);
    expect(new Date(PROBE).getTimezoneOffset()).toBe(HOST_OFFSET);
  });
});
