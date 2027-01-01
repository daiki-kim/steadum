import { describe, expect, it } from "vitest";

import { effectiveDuration, type DurationExercise } from "@/shared/workouts";

/**
 * WK-6 (DESIGN-7 2.3): a session's duration is the one the user entered,
 * else the cardio total of a cardio-only session, else none. It is never
 * computed from start to completion.
 */
const cardio = (...seconds: Array<number | null>): DurationExercise => ({
  recordMode: "cardio",
  sets: seconds.map((durationSeconds) => ({ kind: "working" as const, durationSeconds })),
});
const strength: DurationExercise = { recordMode: "weighted", sets: [{ kind: "working", durationSeconds: null }] };

describe("effectiveDuration", () => {
  it("is the cardio total of a cardio-only session with nothing entered (the PO's walk)", () => {
    expect(effectiveDuration(null, [cardio(3600)])).toEqual({ seconds: 3600, source: "cardio" });
    expect(effectiveDuration(null, [cardio(1800, null, 615), cardio(600)])).toEqual({ seconds: 3015, source: "cardio" });
  });

  it("is none once a strength exercise is in the session, even without sets", () => {
    expect(effectiveDuration(null, [cardio(3600), strength])).toBeNull();
    expect(effectiveDuration(null, [cardio(3600), { recordMode: "bodyweight", sets: [] }])).toBeNull();
  });

  it("is the entered value whatever the exercises (it wins over the cardio total)", () => {
    expect(effectiveDuration(2700, [cardio(3600)])).toEqual({ seconds: 2700, source: "entered" });
    expect(effectiveDuration(2700, [cardio(3600), strength])).toEqual({ seconds: 2700, source: "entered" });
    expect(effectiveDuration(2700, [])).toEqual({ seconds: 2700, source: "entered" });
  });

  it("is none for a session without exercises or without any cardio time", () => {
    expect(effectiveDuration(null, [])).toBeNull();
    expect(effectiveDuration(null, [cardio(null)])).toBeNull();
    expect(effectiveDuration(null, [cardio()])).toBeNull();
  });

  it("counts only working cardio entries", () => {
    expect(effectiveDuration(null, [{ recordMode: "cardio", sets: [{ kind: "warmup", durationSeconds: 600 }, { kind: "working", durationSeconds: 60 }] }])).toEqual({
      seconds: 60,
      source: "cardio",
    });
  });
});
