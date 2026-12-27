import { afterEach, describe, expect, it, vi } from "vitest";

import { register } from "@/instrumentation";
import { policyContactEmail, policyEffectiveDate, warnInvalidPolicyConfig } from "@/server/config/policy";

/**
 * BETA-1: the policy pages' contact address and effective date come from two
 * optional environment variables, read at request time. A value that is not
 * an address or a calendar date counts as unset, so the page keeps the
 * wording it has without it.
 */
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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

/**
 * FIX-18: a value that is set but invalid is ignored silently on the pages, so
 * the server says so once when it starts, naming the variable and never its
 * value (an address is personal data; logs are kept).
 */
describe("the startup warning", () => {
  const BAD_ADDRESS = "secret-person@nowhere";
  const BAD_DATE = "2026-02-30";

  function warnings() {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnInvalidPolicyConfig();
    return warn.mock.calls.map((args) => args.map(String).join(" "));
  }

  it("is silent when both are unset, blank or valid", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "");
    vi.stubEnv("STEADUM_POLICY_DATE", "   ");
    expect(warnings()).toEqual([]);
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "contact@steadum.invalid");
    vi.stubEnv("STEADUM_POLICY_DATE", "2026-12-27");
    expect(warnings()).toEqual([]);
  });

  it("names an invalid STEADUM_CONTACT_EMAIL without its value", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", BAD_ADDRESS);
    vi.stubEnv("STEADUM_POLICY_DATE", "2026-12-27");
    const lines = warnings();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("STEADUM_CONTACT_EMAIL");
    expect(lines[0]).not.toContain("STEADUM_POLICY_DATE");
    expect(lines[0]).not.toContain("secret-person");
    expect(lines[0]).not.toContain("nowhere");
  });

  it("names an invalid STEADUM_POLICY_DATE without its value", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "");
    vi.stubEnv("STEADUM_POLICY_DATE", BAD_DATE);
    const lines = warnings();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("STEADUM_POLICY_DATE");
    expect(lines[0]).not.toContain("STEADUM_CONTACT_EMAIL");
    expect(lines[0]).not.toContain(BAD_DATE);
  });

  it("is one line when both are invalid", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", BAD_ADDRESS);
    vi.stubEnv("STEADUM_POLICY_DATE", BAD_DATE);
    const lines = warnings();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("STEADUM_CONTACT_EMAIL");
    expect(lines[0]).toContain("STEADUM_POLICY_DATE");
    expect(lines[0]).not.toContain("secret-person");
    expect(lines[0]).not.toContain(BAD_DATE);
  });

  it("runs when the Node.js server starts (instrumentation register), not in the edge runtime", async () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", BAD_ADDRESS);
    vi.stubEnv("STEADUM_POLICY_DATE", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(warn).not.toHaveBeenCalled();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("STEADUM_CONTACT_EMAIL");
  });
});
