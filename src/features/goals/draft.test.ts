import { describe, expect, it } from "vitest";

import { checkGoalDraft, toStartBody } from "./draft";

const TODAY = "2026-06-10";

describe("checkGoalDraft", () => {
  it("requires 目標体重 and accepts empty optional inputs", () => {
    expect(checkGoalDraft({ weight: "", bodyFat: "", deadline: "" }, TODAY)).toEqual({ weight: "required" });
    expect(checkGoalDraft({ weight: "68", bodyFat: "", deadline: "" }, TODAY)).toEqual({});
  });

  it("uses the 体組成 ranges and decimals, accepting full-width digits", () => {
    expect(checkGoalDraft({ weight: "abc", bodyFat: "0.5", deadline: "" }, TODAY)).toEqual({ weight: "number", bodyFat: "range" });
    expect(checkGoalDraft({ weight: "68.123", bodyFat: "15.25", deadline: "" }, TODAY)).toEqual({ weight: "decimals", bodyFat: "decimals" });
    expect(checkGoalDraft({ weight: "６８．５", bodyFat: "", deadline: "" }, TODAY)).toEqual({});
  });

  it("refuses a 達成期限 before today and accepts today", () => {
    expect(checkGoalDraft({ weight: "68", bodyFat: "", deadline: "2026-06-09" }, TODAY)).toEqual({ deadline: "past" });
    expect(checkGoalDraft({ weight: "68", bodyFat: "", deadline: TODAY }, TODAY)).toEqual({});
  });
});

describe("toStartBody", () => {
  it("sends empty optional inputs as null", () => {
    expect(toStartBody({ weight: "68.5", bodyFat: "", deadline: "" })).toEqual({ targetWeightKg: 68.5, targetBodyFatPercent: null, deadline: null });
    expect(toStartBody({ weight: "68", bodyFat: "15", deadline: "2026-09-30" })).toEqual({ targetWeightKg: 68, targetBodyFatPercent: 15, deadline: "2026-09-30" });
  });
});
