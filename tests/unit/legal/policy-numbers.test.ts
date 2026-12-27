import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ENDED_INVITE_RETENTION_DAYS } from "@/server/auth/access";
import { SESSION_TTL_DAYS } from "@/server/auth/session-token";

/**
 * INV-4: the periods the privacy policy states come from the code that
 * enforces them. Changing either without the copy (or the copy alone) fails
 * here. Backup periods are checked against the S3 lifecycle in
 * tests/unit/release/backup-retention-copy.test.ts.
 */

const root = path.resolve(__dirname, "../../..");
const stored = (locale: "ja" | "en") => JSON.parse(readFileSync(path.join(root, `messages/${locale}/legal.json`), "utf8")).privacy.sections.stored.items;

/** The one number of days in `text`, with a no-break space between the figure and its unit. */
function daysIn(text: string, pattern: RegExp): number {
  const match = pattern.exec(text);
  if (!match) throw new Error(`no period in: ${text}`);
  return Number(match[1]);
}

const JA_DAYS = /(\d+)\xa0日/;
const EN_DAYS = /(\d+)\xa0days/;

describe("periods on the privacy policy (INV-4)", () => {
  it("the sign-in session's longest life is SESSION_TTL_DAYS", () => {
    expect(daysIn(stored("ja").technical, JA_DAYS)).toBe(SESSION_TTL_DAYS);
    expect(daysIn(stored("en").technical, EN_DAYS)).toBe(SESSION_TTL_DAYS);
  });

  it("an unused invite's address is deleted ENDED_INVITE_RETENTION_DAYS after it ended", () => {
    expect(daysIn(stored("ja").invite, JA_DAYS)).toBe(ENDED_INVITE_RETENTION_DAYS);
    expect(daysIn(stored("en").invite, EN_DAYS)).toBe(ENDED_INVITE_RETENTION_DAYS);
  });

  it("finds a period only with the no-break space that keeps it on one line", () => {
    expect(() => daysIn("最長 30 日", JA_DAYS)).toThrow(/no period/);
    expect(daysIn("最長\xa030\xa0日", JA_DAYS)).toBe(30);
  });
});
