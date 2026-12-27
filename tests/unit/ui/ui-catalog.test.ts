import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readMessageUsage } from "../../support/message-usage";

const uiDir = fileURLToPath(new URL("../../../src/ui/", import.meta.url));
const legalDir = fileURLToPath(new URL("../../../src/features/legal/", import.meta.url));

const legalKeys = (dir: string) => {
  const usage = readMessageUsage(dir);
  return [...usage.exact, ...usage.prefixes].filter((key) => key.startsWith("legal."));
};

/**
 * FIX-18: shared UI (src/ui) reads no feature's catalog; the beta label's word
 * is a brand-level key, not one of the policy pages' (`legal.*`).
 */
describe("src/ui and the legal catalog", () => {
  it("src/ui reads no legal.* key", () => {
    expect(legalKeys(uiDir)).toEqual([]);
  });

  it("the check sees legal.* keys where they are read (src/features/legal)", () => {
    expect(legalKeys(legalDir).length).toBeGreaterThan(0);
  });
});
