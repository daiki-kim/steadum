import { describe, expect, it } from "vitest";

import { buildHeatmap, FIT_GAP, FIT_PITCH, fitWeeks, gridGeometry } from "./grid";

/** MOTION-2: a map in fit-to-width mode shows as many whole weeks as its container holds, today's last. */
describe("fitWeeks: weeks = clamp(floor((width + gap) / pitch), 4, 53)", () => {
  it("uses the 11px cell and 3px gap of the intro maps", () => {
    expect([FIT_PITCH, FIT_GAP]).toEqual([14, 3]);
  });

  it.each([
    [326, 23],
    [435, 31],
    // Exactly one more week fits once the width reaches n × pitch − gap.
    [22 * 14 - 3, 22],
    [22 * 14 - 4, 21],
    // Clamped to 4 weeks on a sliver and to the 53 weeks of the data on a wide container.
    [0, 4],
    [40, 4],
    [53 * 14 - 3, 53],
    [2000, 53],
  ])("%ipx → %i weeks", (width, weeks) => {
    expect(fitWeeks(width)).toBe(weeks);
  });

  it("reads other cell sizes too", () => {
    expect(fitWeeks(100, 20, 4)).toBe(5);
  });
});

describe("buildHeatmap with fewer weeks", () => {
  it.each([23, 31, 4])("%i weeks end with today's column, the last", (weeks) => {
    // 2026-12-31 is a Thursday: today sits in row 4 of the last column.
    const model = buildHeatmap("2026-12-31", weeks);
    for (const row of model.rows) expect(row).toHaveLength(weeks);
    expect(model.dates.at(-1)).toBe("2026-12-31");
    expect(model.rows[4]![weeks - 1]!.date).toBe("2026-12-31");
    expect(model.rows[5]![weeks - 1]).toBeNull();
    expect(model.dates[0]).toBe(buildHeatmap("2026-12-31").dates[(53 - weeks) * 7]);
    expect(model.dates).toHaveLength((weeks - 1) * 7 + 5);
  });

  it("keeps the 53 weeks by default", () => {
    expect(buildHeatmap("2026-12-31").rows[0]).toHaveLength(53);
  });
});

describe("gridGeometry", () => {
  it("is as wide as the weeks, and puts today's column centre half a cell into the last column", () => {
    expect(gridGeometry(23)).toEqual({ width: 23 * 14 - 3, todayCentre: 22 * 14 + 5.5 });
    expect(gridGeometry(31, 20, 4)).toEqual({ width: 31 * 20 - 4, todayCentre: 30 * 20 + 8 });
  });
});
