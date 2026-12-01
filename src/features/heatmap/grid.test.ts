import { describe, expect, it } from "vitest";

import { buildHeatmap, MONTH_LABEL_MIN_WEEKS, moveIndex } from "./grid";

describe("buildHeatmap", () => {
  // 2026-11-29 is a Sunday: the last week holds only today.
  const model = buildHeatmap("2026-11-29");

  it("lays the 53 weeks out as 7 weekday rows (Sunday first), the last week cut at today", () => {
    expect(model.dates).toHaveLength(52 * 7 + 1);
    expect(model.dates[0]).toBe("2025-11-30");
    expect(model.dates.at(-1)).toBe("2026-11-29");
    expect(model.rows).toHaveLength(7);
    for (const row of model.rows) expect(row).toHaveLength(53);
    expect(model.rows[0]![0]).toEqual({ date: "2025-11-30", index: 0 });
    expect(model.rows[6]![0]).toEqual({ date: "2025-12-06", index: 6 });
    expect(model.rows[0]![52]).toEqual({ date: "2026-11-29", index: model.dates.length - 1 });
    expect(model.rows[1]![52]).toBeNull();
  });

  it("labels a month at the week holding its first day", () => {
    // 2025-12-01 is the Monday of the first week, so November (one day) gets no label.
    expect(model.months[0]).toEqual({ week: 0, month: "2025-12" });
    expect(model.months).toHaveLength(12);
    expect(model.months.at(-1)).toEqual({ week: 48, month: "2026-11" }); // 2026-11-01 is a Sunday
  });
});

describe("the first week's month label", () => {
  it("is shown when the next month starts three or more weeks later", () => {
    // Starts 2026-03-08; 2026-04-01 falls in week 3.
    expect(buildHeatmap("2027-03-07").months.slice(0, 2)).toEqual([
      { week: 0, month: "2026-03" },
      { week: 3, month: "2026-04" },
    ]);
  });

  it("is left out when the next month starts sooner, so the labels do not overlap", () => {
    // Starts 2026-03-15; 2026-04-01 falls in week 2.
    expect(buildHeatmap("2027-03-14").months[0]).toEqual({ week: 2, month: "2026-04" });
  });
});

/** `YYYY-MM-DD` shifted by `n` days. */
const shift = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * FIX-10: on 2026-12-01 the label of the month that had just begun sat in the
 * last column and its text ran past the 53rd week, so the scroller held more
 * than the weeks. Whatever today is, the map is 53 weeks and every label stays
 * inside them.
 */
describe("any today: 53 week columns and every month label inside them", () => {
  // The 1st of a month on each weekday (2026-03-01 is a Sunday … 2026-10-01 a Thursday),
  // the turn of the year, leap days, and today on a Sunday and on a Monday.
  const firsts = ["2026-03-01", "2026-06-01", "2026-12-01", "2026-04-01", "2027-01-01", "2026-08-01", "2026-10-01"];
  const boundaries = [...firsts, "2026-12-31", "2027-12-31", "2028-01-01", "2028-02-29", "2024-02-29", "2026-11-29", "2026-11-30", "2027-02-28", "2028-03-01"];

  it("covers the 1st of a month on every weekday", () => {
    expect(new Set(firsts.map((date) => new Date(`${date}T00:00:00Z`).getUTCDay())).size).toBe(7);
  });

  // Every day of two years, the boundaries above among them.
  const everyDay = Array.from({ length: 731 }, (_, n) => shift("2026-01-01", n));
  it.each([...boundaries, ...everyDay])("%s", (today) => {
    const model = buildHeatmap(today);
    for (const row of model.rows) expect(row).toHaveLength(53);
    expect(model.dates.at(-1)).toBe(today);
    expect(model.rows.flat().filter(Boolean)).toHaveLength(model.dates.length);
    // A label takes MONTH_LABEL_MIN_WEEKS columns from where it starts; one that
    // starts too close to the end is set against the last column instead.
    const boxes = model.months.map(({ week, end }) => (end ? 53 - MONTH_LABEL_MIN_WEEKS : week));
    for (const start of boxes) expect(start + MONTH_LABEL_MIN_WEEKS).toBeLessThanOrEqual(53);
    for (const [i, { week, end }] of model.months.entries()) {
      if (end) expect(week).toBeGreaterThan(53 - MONTH_LABEL_MIN_WEEKS);
      if (i > 0) expect(week - model.months[i - 1]!.week).toBeGreaterThanOrEqual(MONTH_LABEL_MIN_WEEKS);
    }
  });
});

describe("the month that begins in the last weeks", () => {
  it("2026-12-01 (Tuesday): December starts in the last column, so its label ends there", () => {
    const model = buildHeatmap("2026-12-01");
    expect(model.dates[0]).toBe("2025-11-30");
    expect(model.months[0]).toEqual({ week: 0, month: "2025-12" });
    expect(model.months.at(-1)).toEqual({ week: 52, month: "2026-12", end: true });
  });

  it("2027-01-01 (Friday): January begins in the last column too", () => {
    expect(buildHeatmap("2027-01-01").months.at(-1)).toEqual({ week: 52, month: "2027-01", end: true });
  });

  it("a month that begins two columns before the end is set against the end too", () => {
    // 2026-12-01 falls in week 51 when today is in the next week (2026-12-06, a Sunday).
    expect(buildHeatmap("2026-12-06").months.at(-1)).toEqual({ week: 51, month: "2026-12", end: true });
  });

  it("a month with room for its label keeps it at its own week", () => {
    // 2026-11-29 (Sunday): November began at week 48, four columns before the end.
    expect(buildHeatmap("2026-11-29").months.at(-1)).toEqual({ week: 48, month: "2026-11" });
    // 2026-12-13 (Sunday): December began at week 50, three columns before the end.
    expect(buildHeatmap("2026-12-13").months.at(-1)).toEqual({ week: 50, month: "2026-12" });
  });
});

describe("moveIndex (keyboard: ↑↓ one day, ←→ one week, Home/End first day/today)", () => {
  const length = 365;
  it.each([
    ["ArrowDown", 10, 11],
    ["ArrowUp", 10, 9],
    ["ArrowRight", 10, 17],
    ["ArrowLeft", 10, 3],
    ["Home", 10, 0],
    ["End", 10, 364],
    ["ArrowUp", 0, 0],
    ["ArrowLeft", 3, 0],
    ["ArrowRight", 360, 364],
    ["ArrowDown", 364, 364],
  ])("%s from %i → %i", (key, from, to) => {
    expect(moveIndex(from, key, length)).toBe(to);
  });

  it("ignores other keys so Tab and Enter keep their native behaviour", () => {
    expect(moveIndex(10, "Tab", length)).toBeNull();
    expect(moveIndex(10, "Enter", length)).toBeNull();
  });
});
