import { describe, expect, it } from "vitest";

import { checkDraft, parseDecimal, toBody, toDraft } from "./draft";

describe("parseDecimal", () => {
  it.each([
    ["70", 70],
    ["70.25", 70.25],
    [" 70.5 ", 70.5],
    ["70,5", 70.5],
    ["７０．５", 70.5],
  ])("reads %j as %d", (input, value) => {
    expect(parseDecimal(input)).toBe(value);
  });

  it.each(["", "  "])("reads %j as empty", (input) => {
    expect(parseDecimal(input)).toBeNull();
  });

  it.each(["abc", "70kg", "-1", "1e2", "70.", ".5", "7 0"])("refuses %j", (input) => {
    expect(parseDecimal(input)).toBe("invalid");
  });
});

describe("checkDraft", () => {
  it("requires the weight and leaves 体脂肪率 optional", () => {
    expect(checkDraft({ weight: "", bodyFat: "" })).toEqual({ weight: "required" });
    expect(checkDraft({ weight: "70", bodyFat: "" })).toEqual({});
    expect(checkDraft({ weight: "70", bodyFat: "18.5" })).toEqual({});
  });

  it("checks the ranges and decimals the API accepts", () => {
    expect(checkDraft({ weight: "0.9", bodyFat: "" })).toEqual({ weight: "range" });
    expect(checkDraft({ weight: "500.01", bodyFat: "" })).toEqual({ weight: "range" });
    expect(checkDraft({ weight: "70.125", bodyFat: "" })).toEqual({ weight: "decimals" });
    expect(checkDraft({ weight: "x", bodyFat: "" })).toEqual({ weight: "number" });
    expect(checkDraft({ weight: "70", bodyFat: "0.5" })).toEqual({ bodyFat: "range" });
    expect(checkDraft({ weight: "70", bodyFat: "80.1" })).toEqual({ bodyFat: "range" });
    expect(checkDraft({ weight: "70", bodyFat: "18.25" })).toEqual({ bodyFat: "decimals" });
    expect(checkDraft({ weight: "1", bodyFat: "1" })).toEqual({});
    expect(checkDraft({ weight: "500", bodyFat: "80" })).toEqual({});
  });
});

describe("toBody / toDraft", () => {
  it("sends an empty 体脂肪率 as null and the version as given", () => {
    expect(toBody({ weight: "70.5", bodyFat: "" }, null)).toEqual({ weightKg: 70.5, bodyFatPercent: null, version: null });
    expect(toBody({ weight: "70,5", bodyFat: "18" }, 3)).toEqual({ weightKg: 70.5, bodyFatPercent: 18, version: 3 });
  });

  it("shows a record's values as the inputs", () => {
    expect(toDraft({ weightKg: 70.5, bodyFatPercent: null })).toEqual({ weight: "70.5", bodyFat: "" });
    expect(toDraft({ weightKg: 70, bodyFatPercent: 18 })).toEqual({ weight: "70", bodyFat: "18" });
  });
});
