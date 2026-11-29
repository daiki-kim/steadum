import { describe, expect, it } from "vitest";

import {
  copyBody,
  loadBody,
  loadOf,
  moveId,
  parseReps,
  parseWeight,
  recordedWorkingSets,
  sessionStats,
  startConflictOf,
  completionGate,
  inputGuidance,
  setRowState,
  type SessionExercise,
  type WorkoutSession,
  type WorkoutSet,
} from "./model";

const set = (values: Partial<WorkoutSet> = {}): WorkoutSet => ({
  id: crypto.randomUUID(),
  kind: "working",
  weightKg: null,
  reps: null,
  addedWeightKg: null,
  assistanceWeightKg: null,
  version: 1,
  ...values,
});

const entry = (values: Partial<SessionExercise> = {}): SessionExercise => ({
  id: crypto.randomUUID(),
  exerciseId: crypto.randomUUID(),
  name: "ベンチプレス",
  recordMode: "weighted",
  sideMultiplier: 1,
  sets: [],
  version: 1,
  ...values,
});

const session = (exercises: SessionExercise[]): WorkoutSession => ({
  id: crypto.randomUUID(),
  templateId: null,
  name: "",
  note: "",
  status: "active",
  startedAt: "2026-11-28T01:00:00.000Z",
  endedAt: null,
  durationSeconds: null,
  exercises,
  version: 1,
});

describe("recordedWorkingSets (spec 6.6: 実績が入力された本番セット)", () => {
  it("counts working sets with a result: weighted needs weight and reps, bodyweight needs reps", () => {
    const s = session([
      entry({ sets: [set({ weightKg: 60, reps: 8 }), set({ weightKg: 60 }), set({ reps: 8 })] }),
      entry({ recordMode: "bodyweight", sets: [set({ reps: 10 }), set({ addedWeightKg: 5 })] }),
    ]);
    expect(recordedWorkingSets(s)).toBe(2);
  });

  it("does not count warm-ups, even with a result", () => {
    expect(recordedWorkingSets(session([entry({ sets: [set({ kind: "warmup", weightKg: 40, reps: 10 })] })]))).toBe(0);
  });

  it("counts 0 kg × 0 reps as a result (0 is a value, not missing)", () => {
    expect(recordedWorkingSets(session([entry({ sets: [set({ weightKg: 0, reps: 0 })] })]))).toBe(1);
  });
});

describe("sessionStats", () => {
  it("sums the working volume with the side multiplier and the bodyweight reps, warm-ups left out", () => {
    const s = session([
      entry({ sideMultiplier: 2, sets: [set({ weightKg: 20, reps: 10 }), set({ kind: "warmup", weightKg: 10, reps: 10 })] }),
      entry({ sets: [set({ weightKg: 60.5, reps: 3 })] }),
      entry({ recordMode: "bodyweight", sets: [set({ reps: 12, addedWeightKg: 10 }), set({ kind: "warmup", reps: 5 })] }),
    ]);
    expect(sessionStats(s)).toEqual({ exercises: 3, workingSets: 3, volumeKg: 400 + 181.5, bodyweightReps: 12 });
  });
});

describe("parseWeight / parseReps", () => {
  it.each([
    ["", null],
    ["  ", null],
    ["60", 60],
    ["60.125", 60.125],
    ["60,5", 60.5],
    ["０", 0],
  ])("weight %j → %j", (text, value) => {
    expect(parseWeight(text, "zero")).toEqual({ ok: true, value });
  });

  it.each([
    ["abc", "format"],
    ["-1", "min"],
    ["1000.001", "max"],
    ["60.1234", "precision"],
  ])("weight %j is refused (%s)", (text, problem) => {
    expect(parseWeight(text, "zero")).toEqual({ ok: false, problem });
  });

  it("an added or assistance weight must be greater than 0", () => {
    expect(parseWeight("0", "positive")).toEqual({ ok: false, problem: "positive" });
    expect(parseWeight("0.5", "positive")).toEqual({ ok: true, value: 0.5 });
  });

  it.each([
    ["", { ok: true, value: null }],
    ["8", { ok: true, value: 8 }],
    ["0", { ok: true, value: 0 }],
    ["8.5", { ok: false, problem: "integer" }],
    ["1001", { ok: false, problem: "max" }],
    ["-1", { ok: false, problem: "min" }],
    ["x", { ok: false, problem: "format" }],
  ])("reps %j", (text, result) => {
    expect(parseReps(text)).toEqual(result);
  });
});

describe("bodyweight load (spec 6.2: 追加重量と補助重量は同時に指定できない)", () => {
  it("reads the mode from whichever weight is set", () => {
    expect(loadOf(set())).toEqual({ mode: "none", value: "" });
    expect(loadOf(set({ addedWeightKg: 10 }))).toEqual({ mode: "added", value: "10" });
    expect(loadOf(set({ assistanceWeightKg: 15.5 }))).toEqual({ mode: "assistance", value: "15.5" });
  });

  it("always sends both keys, the other one cleared, so the server never holds both", () => {
    expect(loadBody({ mode: "added", value: "10" })).toEqual({ ok: true, value: { addedWeightKg: 10, assistanceWeightKg: null } });
    expect(loadBody({ mode: "assistance", value: "20" })).toEqual({ ok: true, value: { addedWeightKg: null, assistanceWeightKg: 20 } });
    expect(loadBody({ mode: "none", value: "10" })).toEqual({ ok: true, value: { addedWeightKg: null, assistanceWeightKg: null } });
  });

  it("an empty weight in a chosen mode clears both; a zero or malformed one is refused", () => {
    expect(loadBody({ mode: "added", value: "" })).toEqual({ ok: true, value: { addedWeightKg: null, assistanceWeightKg: null } });
    expect(loadBody({ mode: "assistance", value: "0" })).toEqual({ ok: false, problem: "positive" });
  });
});

describe("copyBody (spec 6.5: 目標を実績へコピー)", () => {
  it("creates a working set with the target's values, per record mode", () => {
    expect(copyBody({ weightKg: 60, reps: 8, addedWeightKg: null, assistanceWeightKg: null }, "weighted")).toEqual({
      kind: "working",
      weightKg: 60,
      reps: 8,
    });
    expect(copyBody({ weightKg: null, reps: 10, addedWeightKg: 5, assistanceWeightKg: null }, "bodyweight")).toEqual({
      kind: "working",
      reps: 10,
      addedWeightKg: 5,
      assistanceWeightKg: null,
    });
  });
});

describe("moveId", () => {
  it("swaps with the neighbour and refuses to move past either end", () => {
    expect(moveId(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveId(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveId(["a", "b"], "a", -1)).toBeNull();
    expect(moveId(["a", "b"], "b", 1)).toBeNull();
    expect(moveId(["a"], "x", 1)).toBeNull();
  });
});

describe("completionGate (spec 6.6: 未送信の変更がある場合は完了できない)", () => {
  const job = (slot: string, status: "queued" | "sending" | "failed" | "invalid" | "conflict" | "rejected") => ({ slot, status });
  const prefix = "workout-session:s1:";
  const complete = `${prefix}complete`;
  const field = (slot: string, state: string) => ({ slot, state, submit: () => undefined });

  it("blocks on a change that waits for the user (failed, invalid, conflict, rejected) of this session only", () => {
    const result = completionGate(
      [job(`${prefix}set:a:weightKg`, "failed"), job(`${prefix}name`, "conflict"), job("workout-session:s2:name", "failed"), job(`${prefix}note`, "sending")],
      prefix,
      complete,
    );
    expect(result).toEqual({ blocking: 2, inFlight: 1, dirty: [] });
  });

  it("does not count the completion itself", () => {
    expect(completionGate([job(complete, "failed")], prefix, complete)).toEqual({ blocking: 0, inFlight: 0, dirty: [] });
  });

  it.each(["invalid", "rejected", "conflict", "failed"] as const)("counts %s as blocking", (status) => {
    expect(completionGate([job(`${prefix}set:a:reps`, status)], prefix, complete).blocking).toBe(1);
  });

  it("counts an input with a local field error as blocking, once per slot even with a refused job of the same slot", () => {
    const fields = [field(`${prefix}set:a:reps`, "validationError"), field(`${prefix}set:b:reps`, "validationError")];
    expect(completionGate([job(`${prefix}set:a:reps`, "invalid")], prefix, complete, fields).blocking).toBe(2);
  });

  it("lists inputs whose autosave is still pending, to be saved before completing", () => {
    const typed = field(`${prefix}set:a:weightKg`, "editing");
    const result = completionGate([], prefix, complete, [typed, field(`${prefix}name`, "saved"), field(`${prefix}note`, "idle")]);
    expect(result).toEqual({ blocking: 0, inFlight: 0, dirty: [typed] });
  });
});

describe("startConflictOf (B-012: 409 active_session_exists)", () => {
  it("finds a refused start that another session in progress blocked", () => {
    const jobs = [
      { slot: "workout-start", status: "rejected" as const, error: { kind: "conflict" as const, status: 409, code: "active_session_exists", retryable: false } },
    ];
    expect(startConflictOf(jobs, "workout-start")).toBe(true);
  });

  it("ignores other refusals and other slots", () => {
    const refused = { kind: "not_found" as const, status: 404, code: "not_found", retryable: false };
    expect(startConflictOf([{ slot: "workout-start", status: "rejected", error: refused }], "workout-start")).toBe(false);
    expect(
      startConflictOf(
        [{ slot: "other", status: "rejected", error: { kind: "conflict", status: 409, code: "active_session_exists", retryable: false } }],
        "workout-start",
      ),
    ).toBe(false);
  });
});

describe("inputGuidance (spec 6.2)", () => {
  it("asks a weighted barbell exercise for the total including the bar", () => {
    expect(inputGuidance({ recordMode: "weighted", sideMultiplier: 1 }, "barbell")).toEqual(["barbellHint"]);
  });
  it("asks an exercise entered per side for one side's values", () => {
    expect(inputGuidance({ recordMode: "weighted", sideMultiplier: 2 }, "dumbbell")).toEqual(["perSideHint"]);
    expect(inputGuidance({ recordMode: "weighted", sideMultiplier: 2 }, "barbell")).toEqual(["barbellHint", "perSideHint"]);
  });
  it("says nothing for other equipment, for an unknown one (the catalog row is gone or not loaded) and for bodyweight", () => {
    expect(inputGuidance({ recordMode: "weighted", sideMultiplier: 1 }, "smith-machine")).toEqual([]);
    expect(inputGuidance({ recordMode: "weighted", sideMultiplier: 1 }, null)).toEqual([]);
    expect(inputGuidance({ recordMode: "bodyweight", sideMultiplier: 1 }, "barbell")).toEqual([]);
  });
});

describe("setRowState (QA-4: one 保存しました per set)", () => {
  it("is saved once every changed value is saved, whatever their number", () => {
    expect(setRowState(["saved", "saved", "saved"])).toBe("saved");
    expect(setRowState(["idle", "saved", "idle"])).toBe("saved");
    expect(setRowState(["idle", "idle", "idle"])).toBe("idle");
  });
  it("says saving, then typing, before saved", () => {
    expect(setRowState(["saved", "saving", "editing"])).toBe("saving");
    expect(setRowState(["saved", "editing", "idle"])).toBe("editing");
  });
  it("leaves a value that needs the user to its own status (with its action)", () => {
    for (const state of ["networkError", "validationError", "conflict", "retrying"] as const) {
      expect(setRowState(["saved", state, "saving"])).toBe("idle");
    }
  });
});
