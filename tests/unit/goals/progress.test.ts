import { describe, expect, it } from "vitest";

import { daysUntil, goalProgress, type BodyGoal } from "@/shared/goals";

const goal = (overrides: Partial<BodyGoal> = {}): BodyGoal => ({
  id: "00000000-0000-4000-8000-000000000001",
  targetWeightKg: 68,
  targetBodyFatPercent: 15,
  deadline: null,
  status: "active",
  startWeightKg: 72.3,
  startBodyFatPercent: 21.4,
  startedAt: "2026-06-01T00:00:00.000Z",
  startedOn: "2026-06-01",
  endedAt: null,
  endedOn: null,
  version: 1,
  ...overrides,
});

describe("goalProgress (spec 9.2)", () => {
  it("gives 開始値・現在値・目標値, 目標までの差 (target − current) and 開始後の変化量 (current − start) without float noise", () => {
    const progress = goalProgress(goal(), { weight: { date: "2026-06-10", value: 70.1 }, bodyFat: { date: "2026-06-09", value: 19.3 } });
    expect(progress).toEqual({
      weight: { start: 72.3, current: 70.1, target: 68, toTarget: -2.1, sinceStart: -2.2 },
      bodyFat: { start: 21.4, current: 19.3, target: 15, toTarget: -4.3, sinceStart: -2.1 },
    });
  });

  it("is positive when the value must go up (a bulk) and 0 (not -0) at the target", () => {
    const progress = goalProgress(goal({ targetWeightKg: 75, startWeightKg: 75 }), { weight: { date: "2026-06-10", value: 75 }, bodyFat: null });
    expect(Object.is(progress.weight.toTarget, 0)).toBe(true);
    expect(Object.is(progress.weight.sinceStart, 0)).toBe(true);
    const bulk = goalProgress(goal({ targetWeightKg: 75 }), { weight: { date: "2026-06-10", value: 72.75 }, bodyFat: null });
    expect(bulk.weight.toTarget).toBe(2.25);
  });

  it("leaves differences null where a value is missing, and has no 体脂肪率 series without a 目標体脂肪率", () => {
    const noStart = goalProgress(goal({ startWeightKg: null, startBodyFatPercent: null }), {
      weight: { date: "2026-06-10", value: 70 },
      bodyFat: null,
    });
    expect(noStart.weight).toEqual({ start: null, current: 70, target: 68, toTarget: -2, sinceStart: null });
    expect(noStart.bodyFat).toEqual({ start: null, current: null, target: 15, toTarget: null, sinceStart: null });

    const noCurrent = goalProgress(goal({ targetBodyFatPercent: null }), { weight: null, bodyFat: null });
    expect(noCurrent.weight).toEqual({ start: 72.3, current: null, target: 68, toTarget: null, sinceStart: null });
    expect(noCurrent.bodyFat).toBeNull();
  });
});

describe("daysUntil", () => {
  it("counts calendar days, negative once the deadline has passed", () => {
    expect(daysUntil("2026-06-10", "2026-06-10")).toBe(0);
    expect(daysUntil("2026-06-10", "2026-07-10")).toBe(30);
    expect(daysUntil("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysUntil("2026-06-10", "2026-06-09")).toBe(-1);
  });
});
