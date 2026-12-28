import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** FIX-28 (design audit A): the copy limits of the Today, Progress, Body and Goals polish. */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (locale: string, name: string) => JSON.parse(readFileSync(`${root}/messages/${locale}/${name}.json`, "utf8"));

describe("audit A copy", () => {
  it("keeps the nutrition disclaimer under the totals within 40 Japanese characters (GAP-1 / UX-4)", () => {
    const note: string = read("ja", "meals").disclaimerNote;
    expect([...note].length).toBeLessThanOrEqual(40);
    // Still the one sentence of spec 15: reference only, no substitute for diagnosis, treatment or advice, and
    // neither complete nor fitted to the person guaranteed (UX-3).
    for (const part of ["参考情報", "診断", "治療", "助言", "完全性", "適合", "保証しません"]) expect(note).toContain(part);
  });

  it("words the recorded-day notice as a fixed phrase, without the record's values", () => {
    for (const locale of ["ja", "en"]) {
      const existing: string = read(locale, "body").entry.existing;
      expect(existing, locale).not.toMatch(/[{}]/);
      expect(existing, locale).not.toMatch(/\d/);
    }
  });
});
