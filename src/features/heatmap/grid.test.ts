import { describe, expect, it } from "vitest";

import { buildHeatmap, moveIndex } from "./grid";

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
