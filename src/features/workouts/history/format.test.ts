import { describe, expect, it } from "vitest";

import { clockText } from "./format";

describe("clockText (cardio time and pace, WK-4)", () => {
  it("shows minutes and two-digit seconds below an hour", () => {
    expect(clockText(0)).toBe("0:00");
    expect(clockText(45)).toBe("0:45");
    expect(clockText(346)).toBe("5:46");
    expect(clockText(3599)).toBe("59:59");
  });

  it("adds hours from an hour on", () => {
    expect(clockText(3600)).toBe("1:00:00");
    expect(clockText(5405)).toBe("1:30:05");
    expect(clockText(86_400)).toBe("24:00:00");
  });
});
