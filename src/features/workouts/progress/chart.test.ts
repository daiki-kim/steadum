import { describe, expect, it } from "vitest";

import { chartGeometry, niceMax } from "./chart";

describe("niceMax", () => {
  it.each([
    [0, 1],
    [0.4, 0.5],
    [1, 1],
    [7, 10],
    [12, 20],
    [24, 25],
    [62.5, 100],
    [1920, 2000],
    [2100, 2500],
    [4800, 5000],
  ])("%d → %d", (max, expected) => {
    expect(niceMax(max)).toBe(expected);
  });
});

describe("chartGeometry", () => {
  it("places days by date between the first and the last day, and values from 0 to the nice maximum", () => {
    const geometry = chartGeometry(
      [
        { date: "2026-11-01", value: 960 },
        { date: "2026-11-21", value: 1920 },
      ],
      { from: "2026-10-31", to: "2026-11-30" },
    );
    expect(geometry.yMax).toBe(2000);
    expect(geometry.ticks).toEqual([0, 1000, 2000]);
    expect(geometry.dots).toEqual([
      { date: "2026-11-01", value: 960, x: (1 / 30) * 100, y: 48 },
      { date: "2026-11-21", value: 1920, x: (21 / 30) * 100, y: 96 },
    ]);
  });

  it("centres a one-day span and keeps zero values on the axis", () => {
    const geometry = chartGeometry([{ date: "2026-11-01", value: 0 }], { from: "2026-11-01", to: "2026-11-01" });
    expect(geometry.yMax).toBe(1);
    expect(geometry.dots).toEqual([{ date: "2026-11-01", value: 0, x: 50, y: 0 }]);
  });
});
