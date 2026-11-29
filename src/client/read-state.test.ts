import { describe, expect, it } from "vitest";

import { readUnavailable } from "./read-state";

describe("readUnavailable (QA-4)", () => {
  it("is true for a failed read and for a first read paused offline", () => {
    expect(readUnavailable({ data: undefined, isError: true, fetchStatus: "idle" })).toBe(true);
    expect(readUnavailable({ data: undefined, isError: false, fetchStatus: "paused" })).toBe(true);
  });
  it("is false while loading online, and whenever something was loaded", () => {
    expect(readUnavailable({ data: undefined, isError: false, fetchStatus: "fetching" })).toBe(false);
    expect(readUnavailable({ data: [], isError: true, fetchStatus: "idle" })).toBe(false);
    expect(readUnavailable({ data: [], isError: false, fetchStatus: "paused" })).toBe(false);
    expect(readUnavailable({ data: null, isError: false, fetchStatus: "paused" })).toBe(false);
  });
});
