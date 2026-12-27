import { describe, expect, it } from "vitest";

import type { HistoryExercise, HistorySession } from "@/shared/workouts/progress";

import { recentExercises } from "./exercise-links";

const exercise = (exerciseId: string | null, name: string, workingSets = 1): HistoryExercise => ({
  exerciseId,
  name,
  recordMode: "weighted",
  workingSets,
  totalVolumeKg: 100,
  totalReps: null,
  totalDurationSeconds: null,
  totalDistanceM: null,
});

const session = (id: string, exercises: HistoryExercise[]): HistorySession => ({
  id,
  name: id,
  date: "2026-03-01",
  startedAt: "2026-03-01T00:00:00Z",
  endedAt: "2026-03-01T01:00:00Z",
  durationSeconds: 3600,
  exercises,
});

describe("recentExercises", () => {
  it("lists each exercise once in the order last trained, without deleted ones, up to the limit", () => {
    const sessions = [
      session("s2", [exercise("b", "Bench"), exercise(null, "Deleted"), exercise("a", "Squat")]),
      session("s1", [exercise("a", "Squat"), exercise("c", "Row"), exercise("d", "Curl")]),
    ];
    expect(recentExercises(sessions).map((e) => e.id)).toEqual(["b", "a", "c", "d"]);
    expect(recentExercises(sessions, 2).map((e) => e.id)).toEqual(["b", "a"]);
    expect(recentExercises([])).toEqual([]);
  });

  it("leaves out an exercise without a recorded working set in that session, but lists it from another session that has one (QA-4)", () => {
    const sessions = [
      session("s3", [exercise("a", "Squat", 0), exercise("b", "Bench", 1)]),
      session("s2", [exercise("c", "Row", 0)]),
      session("s1", [exercise("a", "Squat", 2)]),
    ];
    expect(recentExercises(sessions).map((e) => e.id)).toEqual(["b", "a"]);
  });
});
