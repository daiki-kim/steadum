import { afterEach, describe, expect, it, vi } from "vitest";

import { policyContactEmail, policyEffectiveDate } from "@/server/config/policy";

/**
 * BETA-1: the policy pages' contact address and effective date come from two
 * optional environment variables, read at request time. A value that is not
 * an address or a calendar date counts as unset, so the page keeps the
 * wording it has without it.
 */
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("STEADUM_CONTACT_EMAIL", () => {
  it("is undefined when unset or blank", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "");
    expect(policyContactEmail()).toBeUndefined();
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "   ");
    expect(policyContactEmail()).toBeUndefined();
  });

  it("is the trimmed address when it is one", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "  contact@steadum.invalid ");
    expect(policyContactEmail()).toBe("contact@steadum.invalid");
  });

  it.each(["not-an-address", "a@b", "two@a.invalid,three@b.invalid", "with space@a.invalid", "x@a.invalid?subject=hi"])(
    "ignores %s, which is not one address",
    (value) => {
      vi.stubEnv("STEADUM_CONTACT_EMAIL", value);
      expect(policyContactEmail()).toBeUndefined();
    },
  );
});

describe("STEADUM_POLICY_DATE", () => {
  it("is undefined when unset or blank", () => {
    vi.stubEnv("STEADUM_POLICY_DATE", "");
    expect(policyEffectiveDate()).toBeUndefined();
  });

  it("is the date when it is a calendar date (YYYY-MM-DD)", () => {
    vi.stubEnv("STEADUM_POLICY_DATE", " 2026-12-27 ");
    expect(policyEffectiveDate()).toBe("2026-12-27");
    vi.stubEnv("STEADUM_POLICY_DATE", "2028-02-29");
    expect(policyEffectiveDate()).toBe("2028-02-29");
  });

  it.each(["2026-02-30", "2027-02-29", "2026-13-01", "2026-1-5", "27 Dec 2026", "2026-12-27T00:00:00Z"])("ignores %s", (value) => {
    vi.stubEnv("STEADUM_POLICY_DATE", value);
    expect(policyEffectiveDate()).toBeUndefined();
  });
});
