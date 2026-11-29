import { describe, expect, it } from "vitest";

import { targetSteps, trendGeometry, valueAxis } from "./geometry";

describe("valueAxis", () => {
  it("starts intake at 0 with a nice top", () => {
    expect(valueAxis([1200, 1850], true)).toEqual({ low: 0, high: 2000, ticks: [0, 1000, 2000] });
    expect(valueAxis([], true)).toEqual({ low: 0, high: 1, ticks: [0, 0.5, 1] });
  });

  it("draws a band around body values instead of from 0", () => {
    const axis = valueAxis([70.4, 69.2, 68], false);
    expect(axis.low).toBeGreaterThan(60);
    expect(axis.low).toBeLessThanOrEqual(68);
    expect(axis.high).toBeGreaterThanOrEqual(70.4);
    expect(axis.high).toBeLessThan(75);
    expect(axis.ticks).toEqual([axis.low, (axis.low + axis.high) / 2, axis.high]);
  });

  it("gives a flat series a band and never goes below 0 for positive values", () => {
    const flat = valueAxis([70, 70], false);
    expect(flat.low).toBeLessThan(70);
    expect(flat.high).toBeGreaterThan(70);
    const small = valueAxis([0.5, 1], false);
    expect(small.low).toBeGreaterThanOrEqual(0);
  });
});

describe("targetSteps", () => {
  const sets = [
    { effectiveFrom: "2026-04-01", calories: 1800 },
    { effectiveFrom: "2026-05-05", calories: 2200 },
    { effectiveFrom: "2026-05-30", calories: 2500 },
  ];

  it("cuts the first set to the span and ends each set the day before the next", () => {
    expect(targetSteps(sets, { from: "2026-05-01", to: "2026-05-20" }, (s) => s.calories)).toEqual([
      { from: "2026-05-01", to: "2026-05-04", value: 1800 },
      { from: "2026-05-05", to: "2026-05-20", value: 2200 },
    ]);
  });

  it("leaves out sets that end before the span or start after it", () => {
    expect(targetSteps(sets, { from: "2026-05-10", to: "2026-05-12" }, (s) => s.calories)).toEqual([
      { from: "2026-05-10", to: "2026-05-12", value: 2200 },
    ]);
    expect(targetSteps(sets, { from: "2026-03-01", to: "2026-03-31" }, (s) => s.calories)).toEqual([]);
  });
});

describe("trendGeometry", () => {
  it("places dots by day and value, and target steps by their days", () => {
    const geometry = trendGeometry({
      values: [
        { date: "2026-05-01", value: 500 },
        { date: "2026-05-11", value: 1500, partial: true },
      ],
      targets: [{ from: "2026-05-01", to: "2026-05-21", value: 1800 }],
      span: { from: "2026-05-01", to: "2026-05-21" },
      zero: true,
    });
    expect(geometry.high).toBe(2000);
    expect(geometry.dots).toEqual([
      { date: "2026-05-01", value: 500, x: 0, y: 25 },
      { date: "2026-05-11", value: 1500, partial: true, x: 50, y: 75 },
    ]);
    expect(geometry.segments).toEqual([{ from: "2026-05-01", to: "2026-05-21", value: 1800, x1: 0, x2: 100, y: 90 }]);
  });

  it("puts the half day around each step's ends, so steps meet between days", () => {
    const { segments } = trendGeometry({
      values: [],
      targets: [
        { from: "2026-05-01", to: "2026-05-05", value: 100 },
        { from: "2026-05-06", to: "2026-05-11", value: 200 },
      ],
      span: { from: "2026-05-01", to: "2026-05-11" },
      zero: true,
    });
    expect(segments[0]!.x2).toBeCloseTo(45);
    expect(segments[1]!.x1).toBeCloseTo(45);
    expect(segments[1]!.y).toBe(100);
  });

  it("includes the target in the band of a body chart and centres a one-day span", () => {
    const geometry = trendGeometry({
      values: [{ date: "2026-05-01", value: 70 }],
      targets: [{ from: "2026-05-01", to: "2026-05-01", value: 65 }],
      span: { from: "2026-05-01", to: "2026-05-01" },
      zero: false,
    });
    expect(geometry.low).toBeLessThanOrEqual(65);
    expect(geometry.high).toBeGreaterThanOrEqual(70);
    expect(geometry.dots[0]!.x).toBe(50);
    expect(geometry.segments[0]).toMatchObject({ x1: 0, x2: 100 });
    expect(geometry.segments[0]!.y).toBeGreaterThanOrEqual(0);
    expect(geometry.dots[0]!.y).toBeLessThanOrEqual(100);
  });
});
