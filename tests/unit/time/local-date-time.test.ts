import { describe, expect, it } from "vitest";

import { localDateTimeToInstant, localTimeOf } from "@/shared/time";

/**
 * WK-6: the session's 開始 is a local date and time in the user's time-zone
 * setting, not the device's. These pin the conversion both ways, at the day
 * boundary and across DST.
 */
describe("localDateTimeToInstant", () => {
  it("reads the wall clock in the given zone, not the host's", () => {
    expect(localDateTimeToInstant("2026-03-10", "23:30", "Asia/Tokyo").toISOString()).toBe("2026-03-10T14:30:00.000Z");
    expect(localDateTimeToInstant("2026-03-11", "00:30", "Asia/Tokyo").toISOString()).toBe("2026-03-10T15:30:00.000Z");
    expect(localDateTimeToInstant("2026-01-10", "23:30", "America/New_York").toISOString()).toBe("2026-01-11T04:30:00.000Z");
    expect(localDateTimeToInstant("2026-07-10", "00:30", "America/New_York").toISOString()).toBe("2026-07-10T04:30:00.000Z");
  });

  it("keeps seconds when given, else 0", () => {
    expect(localDateTimeToInstant("2026-03-10", "18:42:07", "Asia/Tokyo").toISOString()).toBe("2026-03-10T09:42:07.000Z");
    expect(localDateTimeToInstant("2026-03-10", "18:42", "Asia/Tokyo").getUTCSeconds()).toBe(0);
  });

  it("moves a time in a DST gap forward by the gap (02:30 on the spring-forward day is 03:30 EDT)", () => {
    // 2026-03-08: New York skips 02:00-03:00 local.
    const instant = localDateTimeToInstant("2026-03-08", "02:30", "America/New_York");
    expect(instant.toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(localTimeOf(instant, "America/New_York")).toBe("03:30");
  });

  it("takes the earlier of two instants in a DST overlap (01:30 on the fall-back day is EDT)", () => {
    // 2026-11-01: New York repeats 01:00-02:00 local (EDT, then EST).
    expect(localDateTimeToInstant("2026-11-01", "01:30", "America/New_York").toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("refuses a malformed date or time", () => {
    for (const [date, time] of [
      ["2026-02-30", "10:00"],
      ["2026-03-10", "24:00"],
      ["2026-03-10", "10:60"],
      ["2026-03-10", "9:00"],
      ["2026-03-10", ""],
    ] as const) {
      expect(() => localDateTimeToInstant(date, time, "Asia/Tokyo")).toThrow(RangeError);
    }
  });
});

describe("localTimeOf", () => {
  it("is the HH:MM wall clock of the instant in the zone (seconds dropped)", () => {
    expect(localTimeOf(new Date("2026-03-10T14:30:59Z"), "Asia/Tokyo")).toBe("23:30");
    expect(localTimeOf(new Date("2026-03-10T15:05:00Z"), "Asia/Tokyo")).toBe("00:05");
    expect(localTimeOf(new Date("2026-03-10T15:05:00Z"), "America/New_York")).toBe("11:05");
  });

  it("round-trips with localDateTimeToInstant", () => {
    const instant = localDateTimeToInstant("2026-12-30", "07:45", "America/New_York");
    expect(localTimeOf(instant, "America/New_York")).toBe("07:45");
  });
});
