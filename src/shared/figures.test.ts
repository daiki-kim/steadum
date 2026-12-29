import { describe, expect, it } from "vitest";

import { withMinusSign } from "./figures";

describe("withMinusSign (FIX-32)", () => {
  it("turns the leading hyphen-minus Intl writes into U+2212", () => {
    for (const locale of ["ja", "en"]) {
      const text = new Intl.NumberFormat(locale, { maximumFractionDigits: 2, signDisplay: "always" }).format(-3.2);
      expect(text.startsWith("-")).toBe(true);
      expect(withMinusSign(text)).toBe("\u{2212}3.2");
    }
  });

  it("leaves positive, zero and already-signed figures, and hyphens inside a text, as they are", () => {
    expect(withMinusSign("+1.5")).toBe("+1.5");
    expect(withMinusSign("±0")).toBe("±0");
    expect(withMinusSign("\u{2212}2")).toBe("\u{2212}2");
    expect(withMinusSign("2026-06-15")).toBe("2026-06-15");
  });
});
