import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * SEC-7: the withdrawal confirmation tells the user how long deleted data
 * stays in backups. That is the S3 lifecycle: a backup expires after
 * `backup_retention_days`, then its noncurrent version lives
 * `noncurrent_days` more (deploy/terraform). Changing either without the copy
 * (or the copy without them) fails here.
 */

const root = path.resolve(__dirname, "../../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

function retentionDefault(variables: string): number {
  const block = /variable\s+"backup_retention_days"\s*\{[\s\S]*?default\s*=\s*(\d+)/.exec(variables);
  if (!block) throw new Error("backup_retention_days has no numeric default");
  return Number(block[1]);
}

function noncurrentDays(main: string): number {
  const block = /noncurrent_version_expiration\s*\{\s*noncurrent_days\s*=\s*(\S+)\s*\}/.exec(main);
  if (!block) throw new Error("the backup lifecycle has no noncurrent_version_expiration block");
  const value = Number(block[1]);
  if (!Number.isInteger(value)) throw new Error(`noncurrent_days must be a number of days, not ${block[1]}`);
  return value;
}

/** The privacy policy's two backup periods (INV-4): how long backups live, and when deleted data leaves them. */
function weeksInPolicy(): { ja: number[]; en: number[] } {
  const ja = JSON.parse(read("messages/ja/legal.json")).privacy.sections;
  const en = JSON.parse(read("messages/en/legal.json")).privacy.sections;
  const weeks = (texts: string[], pattern: RegExp) =>
    texts.map((text) => {
      const match = pattern.exec(text);
      if (!match) throw new Error(`the policy's backup copy does not name weeks: ${text}`);
      return Number(match[1]);
    });
  return {
    ja: weeks([ja.security.items.backups, ja.rights.items.backups], /約\s(\d+)\s週間/),
    en: weeks([en.security.items.backups, en.rights.items.backups], /about (\d+)\sweeks/),
  };
}

function weeksInCopy(): { ja: number; en: number } {
  const ja = JSON.parse(read("messages/ja/accountDeletion.json")).backups as string;
  const en = JSON.parse(read("messages/en/accountDeletion.json")).backups as string;
  const jaWeeks = /最長 (\d+) 週間ほど/.exec(ja);
  const enWeeks = /up to about (\d+) weeks/.exec(en);
  if (!jaWeeks || !enWeeks) throw new Error(`the backup copy does not name weeks: ${ja} / ${en}`);
  return { ja: Number(jaWeeks[1]), en: Number(enWeeks[1]) };
}

/** Deleted data's longest stay in S3, in whole weeks as the copy says it ("about"). */
const weeksFor = (days: number) => Math.round(days / 7);

describe("the withdrawal copy's backup retention (SEC-7)", () => {
  it("matches backup_retention_days plus the noncurrent days of the S3 lifecycle, in ja and en", () => {
    const days = retentionDefault(read("deploy/terraform/variables.tf")) + noncurrentDays(read("deploy/terraform/main.tf"));
    const copy = weeksInCopy();
    expect(copy.ja).toBe(copy.en);
    expect(copy.ja).toBe(weeksFor(days));
  });

  it("matches the privacy policy's backup periods too, in ja and en (INV-4)", () => {
    const days = retentionDefault(read("deploy/terraform/variables.tf")) + noncurrentDays(read("deploy/terraform/main.tf"));
    const policy = weeksInPolicy();
    expect(policy.ja).toEqual([weeksFor(days), weeksFor(days)]);
    expect(policy.en).toEqual([weeksFor(days), weeksFor(days)]);
  });

  it("reads the settings it is checked against (a longer stay changes the weeks)", () => {
    expect(noncurrentDays("noncurrent_version_expiration {\n  noncurrent_days = 1\n}")).toBe(1);
    expect(() => noncurrentDays("noncurrent_version_expiration {\n  noncurrent_days = var.backup_retention_days\n}")).toThrow(/number of days/);
    expect(retentionDefault('variable "backup_retention_days" {\n  type    = number\n  default = 35\n}')).toBe(35);
    // 35 + 35 days (the old noncurrent setting) would be about 10 weeks, not 5.
    expect(weeksFor(35 + 1)).toBe(5);
    expect(weeksFor(35 + 35)).toBe(10);
  });
});
