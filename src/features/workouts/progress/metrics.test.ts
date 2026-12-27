import { describe, expect, it } from "vitest";

import type { ExerciseProgress } from "@/shared/workouts/progress";

import { METRICS, metricFor, metricUnit, metricValues } from "./metrics";

const base = { exercise: { id: "e", name: "Running", archived: false }, range: "90d" as const, today: "2026-06-15", from: "2026-03-18" };

const cardio: ExerciseProgress = {
  ...base,
  recordMode: "cardio",
  points: [
    { date: "2026-06-01", sessionIds: ["a"], totalDurationSeconds: 1815, totalDistanceM: 5250, averagePaceSecondsPerKm: 346 },
    { date: "2026-06-03", sessionIds: ["b"], totalDurationSeconds: 600, totalDistanceM: null, averagePaceSecondsPerKm: null },
  ],
};

describe("cardio progress values (spec 6.7 有酸素, WK-5)", () => {
  it("offers total time, total distance and average pace, total time first", () => {
    expect(METRICS.cardio).toEqual(["duration", "distance", "pace"]);
    expect(metricFor("cardio", null)).toBe("duration");
    expect(metricFor("cardio", "pace")).toBe("pace");
    // A strength value in the URL does not apply to cardio.
    expect(metricFor("cardio", "volume")).toBe("duration");
    expect(metricFor("weighted", "pace")).toBe("volume");
  });

  it("charts the total time in minutes, every day", () => {
    expect(metricValues(cardio, "duration")).toEqual([
      { date: "2026-06-01", value: 30.25 },
      { date: "2026-06-03", value: 10 },
    ]);
  });

  it("charts distance in km and pace in minutes per km; a day without a distance has no point (not 0)", () => {
    expect(metricValues(cardio, "distance")).toEqual([{ date: "2026-06-01", value: 5.25 }]);
    expect(metricValues(cardio, "pace")).toEqual([{ date: "2026-06-01", value: 346 / 60 }]);
  });

  it("names the unit each value is shown in", () => {
    expect(Object.fromEntries(["volume", "maxWeight", "reps", "maxAdded", "duration", "distance", "pace"].map((m) => [m, metricUnit(m as never)]))).toEqual({
      volume: "kg",
      maxWeight: "kg",
      reps: "reps",
      maxAdded: "kg",
      duration: "clock",
      distance: "km",
      pace: "pace",
    });
  });
});
