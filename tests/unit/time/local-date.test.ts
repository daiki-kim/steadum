import { describe, expect, it } from "vitest";

import {
  addDays,
  compareDate,
  isFutureLocalDate,
  isValidLocalDate,
  isValidTimeZone,
  last53Weeks,
  localDayRange,
  normalizeTimeZone,
  toLocalDate,
  todayIn,
} from "@/shared/time";

const HOUR = 60 * 60 * 1000;

describe("toLocalDate", () => {
  it("puts Asia/Tokyo 23:30 on the same day and 00:30 on the next day", () => {
    // 2026-03-10 23:30 JST = 14:30Z, 2026-03-11 00:30 JST = 15:30Z
    expect(toLocalDate(new Date("2026-03-10T14:30:00Z"), "Asia/Tokyo")).toBe("2026-03-10");
    expect(toLocalDate(new Date("2026-03-10T15:30:00Z"), "Asia/Tokyo")).toBe("2026-03-11");
  });

  it("treats local midnight as the start of the new day", () => {
    expect(toLocalDate(new Date("2026-03-10T15:00:00Z"), "Asia/Tokyo")).toBe("2026-03-11");
    expect(toLocalDate(new Date("2026-03-10T14:59:59.999Z"), "Asia/Tokyo")).toBe("2026-03-10");
  });

  it("re-evaluates the same instant when the time zone changes", () => {
    const instant = new Date("2026-03-10T20:00:00Z");
    expect(toLocalDate(instant, "Asia/Tokyo")).toBe("2026-03-11");
    expect(toLocalDate(instant, "America/New_York")).toBe("2026-03-10");
    expect(toLocalDate(instant, "UTC")).toBe("2026-03-10");
  });

  it("throws on an unknown time zone", () => {
    expect(() => toLocalDate(new Date(), "Mars/Olympus")).toThrow(RangeError);
  });
});

describe("localDayRange", () => {
  it("returns [local midnight, next local midnight) for Asia/Tokyo", () => {
    const { start, end } = localDayRange("2026-03-11", "Asia/Tokyo");
    expect(start.toISOString()).toBe("2026-03-10T15:00:00.000Z");
    expect(end.toISOString()).toBe("2026-03-11T15:00:00.000Z");
  });

  it("is 23 hours on the America/New_York spring-forward day", () => {
    const { start, end } = localDayRange("2026-03-08", "America/New_York");
    expect(start.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(end.toISOString()).toBe("2026-03-09T04:00:00.000Z");
    expect(end.getTime() - start.getTime()).toBe(23 * HOUR);
  });

  it("is 25 hours on the America/New_York fall-back day", () => {
    const { start, end } = localDayRange("2026-11-01", "America/New_York");
    expect(start.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(end.toISOString()).toBe("2026-11-02T05:00:00.000Z");
    expect(end.getTime() - start.getTime()).toBe(25 * HOUR);
  });

  it("agrees with toLocalDate at both edges", () => {
    for (const [date, tz] of [
      ["2026-03-08", "America/New_York"],
      ["2026-11-01", "America/New_York"],
      ["2026-03-11", "Asia/Tokyo"],
      ["2026-09-06", "America/Santiago"], // midnight is skipped (00:00 -> 01:00)
    ] as const) {
      const { start, end } = localDayRange(date, tz);
      expect(toLocalDate(start, tz)).toBe(date);
      expect(toLocalDate(new Date(start.getTime() - 1), tz)).toBe(addDays(date, -1));
      expect(toLocalDate(new Date(end.getTime() - 1), tz)).toBe(date);
      expect(toLocalDate(end, tz)).toBe(addDays(date, 1));
    }
  });

  it("rejects an invalid date", () => {
    expect(() => localDayRange("2026-02-30", "Asia/Tokyo")).toThrow(RangeError);
  });
});

describe("todayIn", () => {
  it("returns the local date of now in the given zone", () => {
    const now = new Date("2026-03-10T15:30:00Z");
    expect(todayIn("Asia/Tokyo", now)).toBe("2026-03-11");
    expect(todayIn("America/New_York", now)).toBe("2026-03-10");
  });

  it("defaults now to the current time", () => {
    expect(isValidLocalDate(todayIn("UTC"))).toBe(true);
  });
});

describe("isFutureLocalDate", () => {
  const now = new Date("2026-03-10T15:30:00Z"); // 2026-03-11 in Tokyo, 2026-03-10 in New York

  it("is false for today and the past, true for tomorrow", () => {
    expect(isFutureLocalDate("2026-03-11", "Asia/Tokyo", now)).toBe(false);
    expect(isFutureLocalDate("2026-03-10", "Asia/Tokyo", now)).toBe(false);
    expect(isFutureLocalDate("2026-03-12", "Asia/Tokyo", now)).toBe(true);
  });

  it("depends on the user's time zone", () => {
    expect(isFutureLocalDate("2026-03-11", "America/New_York", now)).toBe(true);
  });
});

describe("addDays / compareDate / isValidLocalDate", () => {
  it("adds across month, year and leap-day boundaries", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-03-10", 0)).toBe("2026-03-10");
    expect(addDays("2026-03-10", -371)).toBe("2025-03-04");
  });

  it("rejects invalid input", () => {
    expect(() => addDays("2026-13-01", 1)).toThrow(RangeError);
    expect(() => addDays("2026-03-10", 1.5)).toThrow(RangeError);
    expect(() => addDays("9999-12-31", 1)).toThrow(RangeError);
    expect(() => addDays("0100-01-01", -1)).toThrow(RangeError);
    expect(() => addDays("2026-03-10", Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
  });

  it("compares dates chronologically", () => {
    expect(compareDate("2026-03-10", "2026-03-11")).toBeLessThan(0);
    expect(compareDate("2026-03-11", "2026-03-10")).toBeGreaterThan(0);
    expect(compareDate("2026-03-10", "2026-03-10")).toBe(0);
    expect(compareDate("2025-12-31", "2026-01-01")).toBeLessThan(0);
  });

  it("validates YYYY-MM-DD calendar dates", () => {
    expect(isValidLocalDate("2026-03-10")).toBe(true);
    expect(isValidLocalDate("2028-02-29")).toBe(true);
    expect(isValidLocalDate("2026-02-29")).toBe(false);
    expect(isValidLocalDate("2026-04-31")).toBe(false);
    expect(isValidLocalDate("2026-00-10")).toBe(false);
    expect(isValidLocalDate("2026-3-10")).toBe(false);
    expect(isValidLocalDate("2026-03-10T00:00")).toBe(false);
    expect(isValidLocalDate("")).toBe(false);
  });
});

describe("isValidTimeZone", () => {
  it("accepts IANA names and UTC", () => {
    expect(isValidTimeZone("Asia/Tokyo")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
  });

  it("accepts current IANA names that ICU may resolve to legacy names", () => {
    expect(isValidTimeZone("Asia/Kolkata")).toBe(true);
    expect(isValidTimeZone("Europe/Kyiv")).toBe(true);
    expect(isValidTimeZone("Asia/Ho_Chi_Minh")).toBe(true);
    expect(isValidTimeZone("America/Port-au-Prince")).toBe(true);
  });

  it("rejects unknown names, offsets and empty strings", () => {
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("+09:00")).toBe(false);
    expect(isValidTimeZone("-05:00")).toBe(false);
    expect(isValidTimeZone("\u221209:00")).toBe(false); // U+2212 MINUS SIGN
    expect(isValidTimeZone("")).toBe(false);
  });

  it("rejects names with the wrong casing", () => {
    expect(isValidTimeZone("asia/tokyo")).toBe(false);
    expect(isValidTimeZone("ASIA/TOKYO")).toBe(false);
    expect(isValidTimeZone("utc")).toBe(false);
    expect(isValidTimeZone("asia/kolkata")).toBe(false);
    expect(isValidTimeZone("ASIA/KOLKATA")).toBe(false);
  });
});

describe("normalizeTimeZone", () => {
  it("fixes the casing of canonical names", () => {
    expect(normalizeTimeZone("asia/tokyo")).toBe("Asia/Tokyo");
    expect(normalizeTimeZone("ASIA/TOKYO")).toBe("Asia/Tokyo");
    expect(normalizeTimeZone("utc")).toBe("UTC");
  });

  it("keeps valid names as written", () => {
    for (const tz of ["Asia/Tokyo", "UTC", "Asia/Kolkata", "Europe/Kyiv", "Asia/Ho_Chi_Minh"]) {
      expect(normalizeTimeZone(tz)).toBe(tz);
    }
  });

  it("returns null for unknown zones, fixed offsets and empty strings", () => {
    expect(normalizeTimeZone("Mars/Olympus")).toBeNull();
    expect(normalizeTimeZone("+09:00")).toBeNull();
    expect(normalizeTimeZone("\u221209:00")).toBeNull();
    expect(normalizeTimeZone("")).toBeNull();
  });

  it("normalized names are valid", () => {
    for (const tz of ["asia/tokyo", "utc", "US/Eastern", "asia/kolkata", "Etc/UTC"]) {
      expect(isValidTimeZone(normalizeTimeZone(tz)!)).toBe(true);
    }
  });

  it("date functions accept aliases but reject fixed offsets", () => {
    const instant = new Date("2026-03-10T15:30:00Z");
    expect(toLocalDate(instant, "asia/tokyo")).toBe("2026-03-11");
    expect(toLocalDate(instant, "Asia/Kolkata")).toBe("2026-03-10"); // 21:00 IST
    expect(toLocalDate(new Date("2026-03-10T18:30:00Z"), "Asia/Kolkata")).toBe("2026-03-11");
    expect(() => toLocalDate(instant, "+09:00")).toThrow(RangeError);
    expect(() => toLocalDate(instant, "\u221209:00")).toThrow(RangeError);
  });
});

describe("last53Weeks", () => {
  it("returns 53 weeks starting on Sunday by default, the last one cut at today", () => {
    // 2026-03-11 is a Wednesday
    const weeks = last53Weeks("2026-03-11");
    expect(weeks).toHaveLength(53);
    expect(weeks.at(-1)).toEqual(["2026-03-08", "2026-03-09", "2026-03-10", "2026-03-11"]);
    expect(weeks[0]?.[0]).toBe("2025-03-09");
    expect(new Date(`${weeks[0]?.[0]}T00:00:00Z`).getUTCDay()).toBe(0);
    for (const week of weeks.slice(0, -1)) expect(week).toHaveLength(7);
  });

  it("is consecutive with no gaps or duplicates", () => {
    const days = last53Weeks("2026-03-11").flat();
    expect(days).toHaveLength(52 * 7 + 4);
    for (let i = 1; i < days.length; i++) expect(days[i]).toBe(addDays(days[i - 1]!, 1));
  });

  it("supports Monday as the week start", () => {
    const weeks = last53Weeks("2026-03-11", 1);
    expect(weeks).toHaveLength(53);
    expect(weeks.at(-1)).toEqual(["2026-03-09", "2026-03-10", "2026-03-11"]);
    expect(weeks[0]?.[0]).toBe("2025-03-10");
  });

  it("has a single-day final week when today is the week start", () => {
    expect(last53Weeks("2026-03-08").at(-1)).toEqual(["2026-03-08"]);
    expect(last53Weeks("2026-03-07").at(-1)).toHaveLength(7);
  });

  it("rejects an invalid date", () => {
    expect(() => last53Weeks("2026-02-30")).toThrow(RangeError);
  });

  it("rejects a week start other than 0 or 1 at runtime", () => {
    expect(() => last53Weeks("2026-03-11", 2 as never)).toThrow(RangeError);
    expect(() => last53Weeks("2026-03-11", -1 as never)).toThrow(RangeError);
  });
});
