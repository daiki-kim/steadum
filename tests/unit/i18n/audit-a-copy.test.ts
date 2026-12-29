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

  // Spec 15 outranks the copy guidelines' 80 characters for these three notes (FIX-32): each names a reference,
  // diagnosis, treatment and advice, and the nutrition note also that values may be incomplete or unsuited. Each
  // is one sentence with its subject.
  const SPEC_15 = {
    ja: [/参考/, /診断/, /治療/, /助言/],
    en: [/\breference\b/, /\bdiagnosis\b/, /\btreatment\b/, /\badvice\b/],
  } as const;
  const NUTRITION_ONLY = { ja: [/完全性/, /適合/, /保証しません/], en: [/\bincomplete\b/, /\bunsuited\b/] } as const;
  const SUBJECT = {
    nutrition: { ja: /^栄養値は/, en: /^Nutrition values are / },
    goal: { ja: /^身体目標は/, en: /^Body goals are / },
    metabolism: { ja: /^BMR・TDEE は/, en: /^BMR and TDEE are / },
  } as const;

  for (const locale of ["ja", "en"] as const) {
    it(`${locale}: the nutrition, body-goal and BMR/TDEE notes each carry every spec 15 term, in one sentence with a subject (FIX-32)`, () => {
      const notes = {
        nutrition: read(locale, "meals").disclaimerNote as string,
        goal: read(locale, "goals").disclaimer as string,
        metabolism: read(locale, "metabolism").disclaimer as string,
      };
      for (const [key, note] of Object.entries(notes) as [keyof typeof notes, string][]) {
        for (const term of SPEC_15[locale]) expect(note, key).toMatch(term);
        expect(note, key).toMatch(SUBJECT[key][locale]);
        expect(note.split(/[。.](?=\s|$)/).filter((part) => part.trim()).length, key).toBe(1);
      }
      for (const term of NUTRITION_ONLY[locale]) expect(notes.nutrition).toMatch(term);
      // One wording on Today and in Settings: no 医療 / 専門家 / "medical" in one note but not the others (UX-4).
      for (const note of Object.values(notes)) expect(note).not.toMatch(/医療|専門家|medical/);
    });
  }

  it("words the recorded-day notice as a fixed phrase, without the record's values", () => {
    for (const locale of ["ja", "en"]) {
      const existing: string = read(locale, "body").entry.existing;
      expect(existing, locale).not.toMatch(/[{}]/);
      expect(existing, locale).not.toMatch(/\d/);
    }
  });
});
