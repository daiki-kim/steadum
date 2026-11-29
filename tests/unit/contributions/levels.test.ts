import { describe, expect, it } from "vitest";

import { contributionHref, contributionLevel, mealLevel, workoutLevel } from "@/shared/contributions";

describe("workoutLevel (spec 11.2: working sets of completed sessions)", () => {
  it.each([
    [0, 0],
    [1, 1],
    [4, 1],
    [5, 2],
    [8, 2],
    [9, 3],
    [12, 3],
    [13, 4],
    [250, 4],
  ])("%i sets → level %i", (count, level) => {
    expect(workoutLevel(count)).toBe(level);
    expect(contributionLevel("workouts", count)).toBe(level);
  });
});

describe("mealLevel (spec 11.3: meal slots with at least one entry)", () => {
  it.each([
    [0, 0],
    [1, 1],
    [2, 2],
    [3, 3],
    [4, 4],
  ])("%i slots → level %i", (count, level) => {
    expect(mealLevel(count)).toBe(level);
    expect(contributionLevel("meals", count)).toBe(level);
  });
});

describe("contributionHref (DESIGN.md Navigation and URLs)", () => {
  it("links each kind to its own dated screen", () => {
    expect(contributionHref("workouts", "2026-09-02")).toBe("/workouts/2026-09-02");
    expect(contributionHref("meals", "2026-09-02")).toBe("/meals/2026-09-02");
  });
});
