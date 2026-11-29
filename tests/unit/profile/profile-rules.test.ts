import { afterEach, describe, expect, it, vi } from "vitest";

import { ACTIVITY_FACTOR_MAX, ACTIVITY_FACTOR_MIN, BMR_SEXES, LOCALES } from "@/server/db/tables/enums";
import { profiles } from "@/server/db/schema";
import {
  ACTIVITY_FACTOR_MAX as SHARED_FACTOR_MAX,
  ACTIVITY_FACTOR_MIN as SHARED_FACTOR_MIN,
  BMR_SEXES as SHARED_SEXES,
  DEFAULT_TIME_ZONE,
  birthDateProblem,
  isOfferedTimeZone,
  isValidActivityFactor,
  isValidHeightCm,
  LOCALES as SHARED_LOCALES,
  offeredTimeZones,
  parseDecimalInput,
  timeZoneChoices,
  utcOffsetLabel,
} from "@/shared/profile";
import { normalizeTimeZone } from "@/shared/time";

describe("shared profile rules", () => {
  it("match the value sets and ranges the database enforces", () => {
    expect(SHARED_LOCALES).toEqual(LOCALES);
    expect(SHARED_SEXES).toEqual(BMR_SEXES);
    expect(SHARED_FACTOR_MIN).toBe(ACTIVITY_FACTOR_MIN);
    expect(SHARED_FACTOR_MAX).toBe(ACTIVITY_FACTOR_MAX);
    expect(DEFAULT_TIME_ZONE).toBe(profiles.timezone.default);
  });

  it.each([
    [1.2, true],
    [1.9, true],
    [1.55, true],
    [1.19, false],
    [1.91, false],
    [1.555, false],
    [Number.NaN, false],
  ])("activity factor %s valid: %s", (value, valid) => {
    expect(isValidActivityFactor(value)).toBe(valid);
  });

  it.each([
    [50, true],
    [250, true],
    [170.5, true],
    [49.9, false],
    [250.1, false],
    [170.25, false],
    [Number.POSITIVE_INFINITY, false],
  ])("height %s valid: %s", (value, valid) => {
    expect(isValidHeightCm(value)).toBe(valid);
  });

  it("refuses a birth date before 1900, after today, or not a calendar date", () => {
    expect(birthDateProblem("1990-04-01", "2026-11-28")).toBeNull();
    expect(birthDateProblem("1900-01-01", "2026-11-28")).toBeNull();
    expect(birthDateProblem("2026-11-28", "2026-11-28")).toBeNull();
    expect(birthDateProblem("2026-11-29", "2026-11-28")).toBe("future");
    expect(birthDateProblem("1899-12-31", "2026-11-28")).toBe("tooEarly");
    expect(birthDateProblem("1990-02-30", "2026-11-28")).toBe("format");
    expect(birthDateProblem("19900401", "2026-11-28")).toBe("format");
  });

  it.each([
    ["", null],
    ["  ", null],
    ["170", 170],
    [" 170.5 ", 170.5],
    ["1.55", 1.55],
    ["abc", "invalid"],
    ["1e2", "invalid"],
    ["-5", "invalid"],
    ["1,5", "invalid"],
    [".5", "invalid"],
  ])("parses the decimal input %j as %j", (text, parsed) => {
    expect(parseDecimalInput(text)).toBe(parsed);
  });
});

describe("offered time zones", () => {
  it("are Intl's zones normalized, sorted, without repeats, and include UTC and the default", () => {
    const zones = offeredTimeZones();
    expect(zones.length).toBeGreaterThan(300);
    expect(new Set(zones).size).toBe(zones.length);
    expect([...zones].sort()).toEqual(zones);
    expect(zones).toContain("Asia/Tokyo");
    expect(zones).toContain("UTC");
    expect(zones).toContain("Pacific/Kiritimati");
    for (const zone of zones) expect(normalizeTimeZone(zone), zone).toBe(zone);
  });

  it("accepts only the listed names: not offsets, other casings, or names Intl merely tolerates", () => {
    expect(isOfferedTimeZone("Asia/Tokyo")).toBe(true);
    expect(isOfferedTimeZone("UTC")).toBe(true);
    for (const value of ["asia/tokyo", "ASIA/TOKYO", "+09:00", "−09:00", "Etc/GMT-9", "Mars/Olympus", "", "US/Eastern"]) {
      expect(isOfferedTimeZone(value), value).toBe(false);
    }
  });

  it("only lists what supportedValuesOf offers, after normalization", () => {
    const supported = new Set(Intl.supportedValuesOf("timeZone").map((zone) => normalizeTimeZone(zone)));
    for (const zone of offeredTimeZones()) {
      if (zone !== "UTC") expect(supported.has(zone), zone).toBe(true);
    }
  });
});

describe("time zone choices", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("labels each zone with its current UTC offset", () => {
    const now = new Date("2026-01-15T00:00:00Z");
    expect(utcOffsetLabel("Asia/Tokyo", now)).toBe("UTC+09:00");
    expect(utcOffsetLabel("UTC", now)).toBe("UTC+00:00");
    expect(utcOffsetLabel("America/New_York", now)).toBe("UTC-05:00");
    expect(utcOffsetLabel("America/New_York", new Date("2026-07-15T00:00:00Z"))).toBe("UTC-04:00");
    expect(utcOffsetLabel("Asia/Kathmandu", now)).toBe("UTC+05:45");

    const choices = timeZoneChoices(now);
    expect(choices.map((choice) => choice.value)).toEqual(offeredTimeZones());
    expect(choices.find((choice) => choice.value === "Asia/Tokyo")).toEqual({ value: "Asia/Tokyo", label: "Asia/Tokyo (UTC+09:00)" });
  });
});
