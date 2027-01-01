import { describe, expect, it } from "vitest";

import {
  copyBody,
  distanceText,
  durationDraftOf,
  durationProblems,
  sameDuration,
  loadBody,
  paceOf,
  parseDistance,
  parseDuration,
  loadOf,
  moveId,
  parseReps,
  parseWeight,
  recordedCounts,
  recordedWorkingSets,
  recordKind,
  sessionStats,
  startConflictOf,
  completionGate,
  inputGuidance,
  setRowState,
  type SessionExercise,
  type WorkoutSession,
  type WorkoutSet,
  minutesText,
  parseDurationMinutes,
  parseStart,
  sessionDuration,
  startDraftOf,
} from "./model";

const set = (values: Partial<WorkoutSet> = {}): WorkoutSet => ({
  id: crypto.randomUUID(),
  kind: "working",
  weightKg: null,
  reps: null,
  addedWeightKg: null,
  assistanceWeightKg: null,
  durationSeconds: null,
  distanceM: null,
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
  durationSource: null,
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
    expect(sessionStats(s)).toEqual({ exercises: 3, workingSets: 3, volumeKg: 400 + 181.5, bodyweightReps: 12, cardioSeconds: 0, cardioDistanceM: null });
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
    expect(copyBody({ weightKg: 60, reps: 8, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: null, distanceM: null }, "weighted")).toEqual({
      kind: "working",
      weightKg: 60,
      reps: 8,
    });
    expect(copyBody({ weightKg: null, reps: 10, addedWeightKg: 5, assistanceWeightKg: null, durationSeconds: null, distanceM: null }, "bodyweight")).toEqual({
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

describe("cardio entries (spec 6.2 有酸素, WK-4)", () => {
  it("counts an entry with a duration as recorded; the distance alone does not count", () => {
    const s = session([entry({ recordMode: "cardio", sets: [set({ durationSeconds: 1800 }), set({ distanceM: 5000 }), set({ durationSeconds: 600, distanceM: 2000 })] })]);
    expect(recordedWorkingSets(s)).toBe(2);
  });

  it("sums the cardio time and distance apart from the weighted volume", () => {
    const s = session([
      entry({ sets: [set({ weightKg: 60, reps: 8 })] }),
      entry({ recordMode: "cardio", sets: [set({ durationSeconds: 1800, distanceM: 5000 }), set({ durationSeconds: 630 }), set({ distanceM: 1000 })] }),
    ]);
    expect(sessionStats(s)).toEqual({ exercises: 2, workingSets: 3, volumeKg: 480, bodyweightReps: 0, cardioSeconds: 2430, cardioDistanceM: 6000 });
  });

  it("has no cardio distance when no entry has one (not 0 km)", () => {
    const s = session([entry({ recordMode: "cardio", sets: [set({ durationSeconds: 600 })] })]);
    expect(sessionStats(s).cardioDistanceM).toBeNull();
    expect(sessionStats(session([])).cardioSeconds).toBe(0);
  });

  it("copies a target entry with its duration and distance, always as a working set", () => {
    const target = { weightKg: null, reps: null, addedWeightKg: null, assistanceWeightKg: null, durationSeconds: 1830, distanceM: 5250 };
    expect(copyBody(target, "cardio")).toEqual({ kind: "working", durationSeconds: 1830, distanceM: 5250 });
    expect(copyBody({ ...target, distanceM: null }, "cardio")).toEqual({ kind: "working", durationSeconds: 1830, distanceM: null });
  });
});

describe("parseDuration (time in minutes and seconds, spec 6.2)", () => {
  it("reads minutes and seconds; an empty part is 0, both empty is not entered", () => {
    expect(parseDuration({ minutes: "30", seconds: "15" })).toEqual({ ok: true, value: 1815 });
    expect(parseDuration({ minutes: "30", seconds: "" })).toEqual({ ok: true, value: 1800 });
    expect(parseDuration({ minutes: "", seconds: "45" })).toEqual({ ok: true, value: 45 });
    expect(parseDuration({ minutes: " ", seconds: "" })).toEqual({ ok: true, value: null });
    expect(parseDuration({ minutes: "９０", seconds: "０５" })).toEqual({ ok: true, value: 5405 });
  });

  it("refuses what the API would refuse: zero, fractions, seconds past 59, more than 24 hours", () => {
    expect(parseDuration({ minutes: "0", seconds: "0" })).toEqual({ ok: false, problem: "positive" });
    expect(parseDuration({ minutes: "1.5", seconds: "" })).toEqual({ ok: false, problem: "integer" });
    expect(parseDuration({ minutes: "abc", seconds: "" })).toEqual({ ok: false, problem: "format" });
    expect(parseDuration({ minutes: "-1", seconds: "" })).toEqual({ ok: false, problem: "min" });
    expect(parseDuration({ minutes: "1", seconds: "60" })).toEqual({ ok: false, problem: "seconds" });
    expect(parseDuration({ minutes: "1440", seconds: "0" })).toEqual({ ok: true, value: 86_400 });
    expect(parseDuration({ minutes: "1440", seconds: "1" })).toEqual({ ok: false, problem: "duration" });
  });

  it("shows a stored duration as minutes and two-digit seconds, and nothing when not entered", () => {
    expect(durationDraftOf(1815)).toEqual({ minutes: "30", seconds: "15" });
    expect(durationDraftOf(5405)).toEqual({ minutes: "90", seconds: "05" });
    expect(durationDraftOf(null)).toEqual({ minutes: "", seconds: "" });
  });
});

describe("parseDistance (km with at most 2 decimals, spec 6.2)", () => {
  it("reads km into metres; empty is not entered", () => {
    expect(parseDistance("5")).toEqual({ ok: true, value: 5000 });
    expect(parseDistance("5.25")).toEqual({ ok: true, value: 5250 });
    expect(parseDistance("0,01")).toEqual({ ok: true, value: 10 });
    expect(parseDistance("1.1")).toEqual({ ok: true, value: 1100 });
    expect(parseDistance("")).toEqual({ ok: true, value: null });
    expect(parseDistance("1000")).toEqual({ ok: true, value: 1_000_000 });
  });

  it("refuses 0, more than 2 decimals, more than 1000 km and text", () => {
    expect(parseDistance("0")).toEqual({ ok: false, problem: "positive" });
    expect(parseDistance("5.255")).toEqual({ ok: false, problem: "distancePrecision" });
    expect(parseDistance("1000.01")).toEqual({ ok: false, problem: "max" });
    expect(parseDistance("-1")).toEqual({ ok: false, problem: "min" });
    expect(parseDistance("5km")).toEqual({ ok: false, problem: "format" });
  });

  it("shows metres as km without trailing zeros", () => {
    expect(distanceText(5000)).toBe("5");
    expect(distanceText(5250)).toBe("5.25");
    expect(distanceText(10)).toBe("0.01");
    expect(distanceText(null)).toBe("");
  });
});

describe("paceOf (minutes per km when a distance is set, spec 6.2)", () => {
  it("is the time per km in whole seconds", () => {
    expect(paceOf(1800, 5000)).toBe(360);
    expect(paceOf(1815, 5250)).toBe(346);
  });

  it("is null without a duration or a distance", () => {
    expect(paceOf(1800, null)).toBeNull();
    expect(paceOf(null, 5000)).toBeNull();
  });
});

describe("durationProblems (each error under its own box, spec 13)", () => {
  it("puts a part's own problem under that part, both when both are wrong", () => {
    expect(durationProblems({ minutes: "abc", seconds: "10" })).toEqual({ minutes: "format" });
    expect(durationProblems({ minutes: "10", seconds: "1.5" })).toEqual({ seconds: "integer" });
    expect(durationProblems({ minutes: "10", seconds: "abc" })).toEqual({ seconds: "format" });
    expect(durationProblems({ minutes: "10", seconds: "75" })).toEqual({ seconds: "seconds" });
    expect(durationProblems({ minutes: "-1", seconds: "75" })).toEqual({ minutes: "min", seconds: "seconds" });
  });

  it("puts a problem of the whole time under the minutes, and nothing for a valid or empty time", () => {
    expect(durationProblems({ minutes: "0", seconds: "0" })).toEqual({ minutes: "positive" });
    expect(durationProblems({ minutes: "1441", seconds: "" })).toEqual({ minutes: "duration" });
    expect(durationProblems({ minutes: "30", seconds: "5" })).toEqual({});
    expect(durationProblems({ minutes: "", seconds: "" })).toEqual({});
  });
});

describe("sameDuration", () => {
  it("compares the time, so 5 and 05 seconds are the same", () => {
    expect(sameDuration({ minutes: "30", seconds: "5" }, { minutes: "30", seconds: "05" })).toBe(true);
    expect(sameDuration({ minutes: "30", seconds: "" }, { minutes: "30", seconds: "00" })).toBe(true);
    expect(sameDuration({ minutes: "30", seconds: "6" }, { minutes: "30", seconds: "05" })).toBe(false);
    expect(sameDuration({ minutes: "x", seconds: "" }, { minutes: "x", seconds: "" })).toBe(true);
  });
});

describe("recordedCounts and recordKind (WK-5: a cardio entry is counted as 記録, never as 本番セット)", () => {
  const strength = () => entry({ sets: [set({ weightKg: 60, reps: 8 }), set({ weightKg: 60, reps: null }), set({ kind: "warmup", weightKg: 20, reps: 10 })] });
  const cardio = () => entry({ recordMode: "cardio", sets: [set({ durationSeconds: 1800 }), set({ distanceM: 5000 })] });

  it("counts strength working sets and cardio entries with a result apart", () => {
    expect(recordedCounts(session([strength(), cardio(), entry({ recordMode: "bodyweight", sets: [set({ reps: 10 })] })]))).toEqual({ sets: 2, entries: 1 });
    expect(recordedCounts(session([cardio()]))).toEqual({ sets: 0, entries: 1 });
    expect(recordedCounts(session([]))).toEqual({ sets: 0, entries: 0 });
  });

  it("says which counts a session's copy names: sets, entries or both", () => {
    expect(recordKind(session([strength()]))).toBe("sets");
    expect(recordKind(session([cardio()]))).toBe("entries");
    expect(recordKind(session([strength(), cardio()]))).toBe("both");
    // A cardio exercise without an entry yet next to recorded sets names only the sets.
    expect(recordKind(session([strength(), entry({ recordMode: "cardio" })]))).toBe("sets");
  });

  it("with nothing recorded, a cardio-only session still speaks of entries; any other of sets", () => {
    expect(recordKind(session([entry({ recordMode: "cardio" })]))).toBe("entries");
    expect(recordKind(session([entry({ recordMode: "cardio" }), entry()]))).toBe("sets");
    expect(recordKind(session([]))).toBe("sets");
  });
});

describe("the session's duration (WK-6, DESIGN-7 2.3)", () => {
  const walk = (seconds: number) => entry({ recordMode: "cardio", sets: [set({ durationSeconds: seconds })] });

  it("shows the cardio total of a cardio-only session with nothing entered, from the current entries", () => {
    // The server's copy says 60 s (stale); the screen follows the entries.
    expect(sessionDuration({ ...session([walk(3600)]), durationSeconds: 60, durationSource: "cardio" })).toEqual({ seconds: 3600, source: "cardio" });
  });

  it("keeps an entered value whatever the exercises, and shows nothing for a strength session without one", () => {
    expect(sessionDuration({ ...session([walk(3600), entry()]), durationSeconds: 2700, durationSource: "entered" })).toEqual({ seconds: 2700, source: "entered" });
    expect(sessionDuration(session([walk(3600), entry()]))).toBeNull();
  });

  it("writes seconds as floored whole minutes (40:15 → 40)", () => {
    expect(minutesText(2415)).toBe("40");
    expect(minutesText(null)).toBe("");
  });

  it("accepts whole minutes 1–1440 (full-width digits too) and refuses 0, 1441 and 1.5", () => {
    expect(parseDurationMinutes("")).toEqual({ ok: true, value: null });
    expect(parseDurationMinutes(" 45 ")).toEqual({ ok: true, value: 2700 });
    expect(parseDurationMinutes("１")).toEqual({ ok: true, value: 60 });
    expect(parseDurationMinutes("1440")).toEqual({ ok: true, value: 86_400 });
    for (const text of ["0", "1441", "1.5", "-5", "abc", "1e2"]) expect(parseDurationMinutes(text), text).toEqual({ ok: false });
  });
});

describe("the session's start (WK-6, DESIGN-7 2.3)", () => {
  // 2026-12-19T15:30Z is 12-20 00:30 in Tokyo and 12-19 10:30 in New York.
  const STARTED = "2026-12-19T15:30:00.000Z";
  const NOW = Date.parse("2026-12-25T00:00:00Z");

  it("shows the start in the profile's zone, not the device's", () => {
    expect(startDraftOf(STARTED, "Asia/Tokyo")).toEqual({ date: "2026-12-20", time: "00:30" });
    expect(startDraftOf(STARTED, "America/New_York")).toEqual({ date: "2026-12-19", time: "10:30" });
  });

  it("reads a typed start in the profile's zone, seconds 0", () => {
    expect(parseStart({ date: "2026-12-19", time: "23:30" }, "Asia/Tokyo", NOW)).toEqual({ ok: true, value: "2026-12-19T14:30:00.000Z" });
    expect(parseStart({ date: "2026-12-19", time: "23:30" }, "America/New_York", NOW)).toEqual({ ok: true, value: "2026-12-20T04:30:00.000Z" });
  });

  it("needs both parts and names the empty one", () => {
    expect(parseStart({ date: "", time: "10:00" }, "Asia/Tokyo", NOW)).toEqual({ ok: false, problem: "startRequired", parts: ["date"] });
    expect(parseStart({ date: "2026-12-19", time: "" }, "Asia/Tokyo", NOW)).toEqual({ ok: false, problem: "startRequired", parts: ["time"] });
  });

  it("refuses a start later than now plus a minute, and accepts now", () => {
    const now = Date.parse("2026-12-19T14:30:00Z"); // 23:30 Tokyo
    expect(parseStart({ date: "2026-12-19", time: "23:31" }, "Asia/Tokyo", now)).toEqual({ ok: true, value: "2026-12-19T14:31:00.000Z" });
    // Only the part that makes it future is named: the time on today, the day after today.
    expect(parseStart({ date: "2026-12-19", time: "23:32" }, "Asia/Tokyo", now)).toEqual({ ok: false, problem: "startFuture", parts: ["time"] });
    expect(parseStart({ date: "2026-12-20", time: "00:00" }, "Asia/Tokyo", now)).toEqual({ ok: false, problem: "startFuture", parts: ["date"] });
  });
});
