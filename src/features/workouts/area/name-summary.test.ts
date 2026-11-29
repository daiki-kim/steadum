import { describe, expect, it } from "vitest";

import { summarizeNames } from "./name-summary";

const more = (count: number) => `ほか ${count} 件`;

describe("summarizeNames (UX-1)", () => {
  it("lists up to three names in full", () => {
    expect(summarizeNames([], more)).toBe("");
    expect(summarizeNames(["A"], more)).toBe("A");
    expect(summarizeNames(["A", "B", "C"], more)).toBe("A · B · C");
  });

  it("shows the first three and counts the rest", () => {
    expect(summarizeNames(["A", "B", "C", "D"], more)).toBe("A · B · C ほか 1 件");
    expect(summarizeNames(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"], more)).toBe("A · B · C ほか 7 件");
  });
});
