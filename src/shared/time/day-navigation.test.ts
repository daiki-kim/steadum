import { describe, expect, it } from "vitest";

import { dayNavigation } from "./day-navigation";

describe("dayNavigation", () => {
  it("offers the previous day and the next day up to today, never past it", () => {
    expect(dayNavigation("2026-06-09", "2026-06-10")).toEqual({ previous: "2026-06-08", next: "2026-06-10", isToday: false, isFuture: false });
    expect(dayNavigation("2026-06-10", "2026-06-10")).toEqual({ previous: "2026-06-09", next: null, isToday: true, isFuture: false });
  });

  it("crosses month and year boundaries", () => {
    expect(dayNavigation("2026-03-01", "2026-06-10").previous).toBe("2026-02-28");
    expect(dayNavigation("2025-12-31", "2026-06-10").next).toBe("2026-01-01");
  });

  it("marks a day after today as future, with no next day", () => {
    expect(dayNavigation("2026-06-11", "2026-06-10")).toMatchObject({ isFuture: true, isToday: false, next: null });
  });
});
