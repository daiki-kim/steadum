// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { GOOGLE_BUTTON_WIDTH, googleButtonWidth } from "./google-button-width";

/** A host inside a row whose measured width is `rowWidth` (jsdom does no layout, so it is stubbed). */
function hostInRow(rowWidth: number): HTMLElement {
  const row = document.createElement("div");
  Object.defineProperty(row, "clientWidth", { configurable: true, value: rowWidth });
  const host = document.createElement("div");
  row.append(host);
  return host;
}

describe("googleButtonWidth (FIX-19, FIX-21)", () => {
  it("asks for Google's usual 280px where the row has room", () => {
    expect(GOOGLE_BUTTON_WIDTH).toBe(280);
    expect(googleButtonWidth(hostInRow(392))).toBe(280);
    expect(googleButtonWidth(hostInRow(280))).toBe(280);
  });

  it("asks for no more than the row's width on a narrow phone, in whole pixels", () => {
    expect(googleButtonWidth(hostInRow(238))).toBe(238);
    expect(googleButtonWidth(hostInRow(238.6))).toBe(238);
  });

  it("falls back to 280px when the row has not been measured (no layout, or no row at all)", () => {
    expect(googleButtonWidth(hostInRow(0))).toBe(280);
    expect(googleButtonWidth(document.createElement("div"))).toBe(280);
  });
});
