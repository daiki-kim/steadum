import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { POLICY_EFFECTIVE_DATE, POLICY_TEXT_SHA256 } from "@/features/legal/policy-version";

/**
 * POLICY-1: the effective date of /privacy and /terms is committed next to a
 * SHA-256 of the policy texts, so a PR that changes the text without bumping
 * the date fails the gate instead of relying on someone remembering.
 *
 * The policy text is the `privacy`, `terms` and `contactEmail` subtrees of
 * messages/ja/legal.json and messages/en/legal.json, hashed as parsed JSON:
 * reindenting the file is not a change, rewording or reordering a point is.
 */
const CONFIG_FILE = "src/features/legal/policy-version.ts";
const LOCALES = ["ja", "en"] as const;
const POLICY_KEYS = ["privacy", "terms", "contactEmail"] as const;

type Catalog = Record<string, unknown>;
type Catalogs = Record<(typeof LOCALES)[number], Catalog>;
type Recorded = { effectiveDate: string; textSha256: string };

function readCatalogs(): Catalogs {
  const read = (locale: string) => JSON.parse(readFileSync(path.join(process.cwd(), "messages", locale, "legal.json"), "utf8")) as Catalog;
  return { ja: read("ja"), en: read("en") };
}

function policyTextHash(catalogs: Catalogs): string {
  const text = Object.fromEntries(LOCALES.map((locale) => [locale, Object.fromEntries(POLICY_KEYS.map((key) => [key, catalogs[locale][key]]))]));
  return createHash("sha256").update(JSON.stringify(text)).digest("hex");
}

/** Null when the recorded hash is the texts' hash; otherwise what to do, naming the file. */
function policyVersionProblem(catalogs: Catalogs, recorded: Recorded): string | null {
  const actual = policyTextHash(catalogs);
  if (actual === recorded.textSha256) return null;
  return (
    `The privacy policy or terms text changed (messages/{ja,en}/legal.json). In ${CONFIG_FILE}, set ` +
    `POLICY_EFFECTIVE_DATE to the planned release day and POLICY_TEXT_SHA256 to "${actual}".`
  );
}

function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** A copy of the catalogs with one string replaced (the path's last key is a string leaf). */
function edited(catalogs: Catalogs, locale: keyof Catalogs, keys: string[], value: string): Catalogs {
  const copy = JSON.parse(JSON.stringify(catalogs)) as Catalogs;
  let node = copy[locale] as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
  const leaf = keys.at(-1)!;
  if (typeof node[leaf] !== "string") throw new Error(`${keys.join(".")} is not a string in ${locale}`);
  node[leaf] = value;
  return copy;
}

const RECORDED: Recorded = { effectiveDate: POLICY_EFFECTIVE_DATE, textSha256: POLICY_TEXT_SHA256 };

describe("the committed policy date (POLICY-1)", () => {
  it("records the hash of today's ja and en privacy and terms texts", () => {
    expect(policyVersionProblem(readCatalogs(), RECORDED)).toBeNull();
  });

  it("is a calendar date, YYYY-MM-DD", () => {
    expect(isCalendarDate(POLICY_EFFECTIVE_DATE), POLICY_EFFECTIVE_DATE).toBe(true);
  });

  it.each([
    ["ja", ["privacy", "sections", "use", "items", "noAds"]],
    ["en", ["privacy", "sections", "use", "items", "noAds"]],
    ["ja", ["terms", "sections", "service", "items", "beta"]],
    ["en", ["terms", "sections", "service", "items", "beta"]],
    ["ja", ["contactEmail", "operator"]],
    ["en", ["privacy", "title"]],
  ] as const)("fails when %s %s changes without a new hash, naming the file to update", (locale, keys) => {
    const changed = edited(readCatalogs(), locale, [...keys], "A reworded point.");
    const problem = policyVersionProblem(changed, RECORDED);
    expect(problem).toContain(CONFIG_FILE);
    expect(problem).toContain("POLICY_EFFECTIVE_DATE");
    expect(problem).toContain(policyTextHash(changed));
  });

  it("fails when the sections are reordered", () => {
    const catalogs = readCatalogs();
    const sections = (catalogs.en.terms as { sections: Record<string, unknown> }).sections;
    const [first, ...rest] = Object.keys(sections);
    (catalogs.en.terms as { sections: Record<string, unknown> }).sections = Object.fromEntries([...rest, first!].map((key) => [key, sections[key]]));
    expect(policyVersionProblem(catalogs, RECORDED)).toContain(CONFIG_FILE);
  });

  it("passes when the text, the date and the hash change together", () => {
    const changed = edited(readCatalogs(), "ja", ["terms", "sections", "service", "items", "beta"], "書き換えた項目です。");
    expect(policyVersionProblem(changed, { effectiveDate: "2027-02-01", textSha256: policyTextHash(changed) })).toBeNull();
  });

  it("ignores the other keys of the catalog and how the file is indented", () => {
    const catalogs = readCatalogs();
    expect(policyTextHash(edited(catalogs, "ja", ["backToLogin"], "戻る"))).toBe(policyTextHash(catalogs));
    expect(policyTextHash(edited(catalogs, "en", ["effectiveDate"], "In force from <time>{date}</time>"))).toBe(policyTextHash(catalogs));
    const reindented = { ja: JSON.parse(JSON.stringify(catalogs.ja, null, 4)) as Catalog, en: catalogs.en };
    expect(policyTextHash(reindented)).toBe(policyTextHash(catalogs));
  });
});

describe("STEADUM_POLICY_DATE is gone from the deployment (POLICY-1)", () => {
  it.each(["deploy/production/compose.yaml", "deploy/production/env.example", ".env.example"])("%s neither passes nor suggests it", (file) => {
    const text = readFileSync(path.join(process.cwd(), file), "utf8");
    // The file is the one that lists the app's other settings, so an empty read cannot pass.
    expect(text).toContain("STEADUM_CONTACT_EMAIL");
    expect(text).not.toContain("STEADUM_POLICY_DATE");
  });
});
