import { describe, expect, it } from "vitest";

import { hasResult, setVolume, workingVolume } from "@/shared/workouts";

describe("setVolume (spec 6.2: weight × reps × side multiplier)", () => {
  it("multiplies weight, reps and the side multiplier", () => {
    expect(setVolume({ weightKg: 60, reps: 10 }, 1)).toBe(600);
    expect(setVolume({ weightKg: 20, reps: 12 }, 2)).toBe(480);
  });

  it("keeps gram precision without floating-point noise", () => {
    // 0.1 × 3 is 0.30000000000000004 in plain floating point.
    expect(setVolume({ weightKg: 0.1, reps: 3 }, 1)).toBe(0.3);
    expect(setVolume({ weightKg: 22.5, reps: 7 }, 2)).toBe(315);
    expect(setVolume({ weightKg: 1.125, reps: 3 }, 1)).toBe(3.375);
  });

  it("is 0 for a zero weight or zero reps (a recorded value, not missing)", () => {
    expect(setVolume({ weightKg: 0, reps: 10 }, 1)).toBe(0);
    expect(setVolume({ weightKg: 50, reps: 0 }, 1)).toBe(0);
  });

  it("is null while the weight or the reps are not entered", () => {
    expect(setVolume({ weightKg: null, reps: 10 }, 1)).toBeNull();
    expect(setVolume({ weightKg: 60, reps: null }, 1)).toBeNull();
  });
});

describe("workingVolume", () => {
  it("sums only working sets with both values, times the side multiplier", () => {
    const sets = [
      { kind: "warmup" as const, weightKg: 40, reps: 10 },
      { kind: "working" as const, weightKg: 60, reps: 8 },
      { kind: "working" as const, weightKg: 62.5, reps: 6 },
      { kind: "working" as const, weightKg: null, reps: 6 },
      { kind: "working" as const, weightKg: 70, reps: null },
    ];
    expect(workingVolume(sets, 1)).toBe(60 * 8 + 62.5 * 6);
    expect(workingVolume(sets, 2)).toBe((60 * 8 + 62.5 * 6) * 2);
  });

  it("is 0 with no working sets", () => {
    expect(workingVolume([], 1)).toBe(0);
    expect(workingVolume([{ kind: "warmup", weightKg: 40, reps: 10 }], 1)).toBe(0);
  });

  it("rounds the total to grams", () => {
    const sets = Array.from({ length: 3 }, () => ({ kind: "working" as const, weightKg: 0.1, reps: 1 }));
    expect(workingVolume(sets, 1)).toBe(0.3);
  });
});

describe("hasResult (what counts as a recorded set, spec 6.6)", () => {
  it("weighted: needs both a weight and reps", () => {
    expect(hasResult({ weightKg: 60, reps: 8, durationSeconds: null }, "weighted")).toBe(true);
    expect(hasResult({ weightKg: 0, reps: 0, durationSeconds: null }, "weighted")).toBe(true);
    expect(hasResult({ weightKg: null, reps: 8, durationSeconds: null }, "weighted")).toBe(false);
    expect(hasResult({ weightKg: 60, reps: null, durationSeconds: null }, "weighted")).toBe(false);
  });

  it("bodyweight: needs reps (added / assistance weight is optional)", () => {
    expect(hasResult({ weightKg: null, reps: 12, durationSeconds: null }, "bodyweight")).toBe(true);
    expect(hasResult({ weightKg: null, reps: null, durationSeconds: null }, "bodyweight")).toBe(false);
  });

  it("cardio: needs the duration (the distance is optional, spec 6.2)", () => {
    expect(hasResult({ weightKg: null, reps: null, durationSeconds: 1800 }, "cardio")).toBe(true);
    expect(hasResult({ weightKg: null, reps: null, durationSeconds: null }, "cardio")).toBe(false);
  });

  it("takes the duration as a required field, so a caller cannot leave it out and count a cardio entry as empty (WK-3 review)", () => {
    // @ts-expect-error durationSeconds is required
    expect(hasResult({ weightKg: 60, reps: 8 }, "weighted")).toBe(true);
  });
});
