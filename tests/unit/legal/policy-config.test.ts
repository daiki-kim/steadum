import { afterEach, describe, expect, it, vi } from "vitest";

import { register } from "@/instrumentation";
import { policyContactEmail, warnInvalidPolicyConfig } from "@/server/config/policy";

/**
 * BETA-1: the policy pages' contact address comes from an optional
 * environment variable, read at request time. A value that is not an address
 * counts as unset, so the page keeps the wording it has without it. The
 * effective date is committed (POLICY-1, policy-version.test.ts), so
 * STEADUM_POLICY_DATE is ignored.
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

/**
 * FIX-18: a value that is set but invalid is ignored silently on the pages, so
 * the server says so once when it starts, naming the variable and never its
 * value (an address is personal data; logs are kept).
 */
describe("the startup warning", () => {
  const BAD_ADDRESS = "secret-person@nowhere";

  function warnings() {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnInvalidPolicyConfig();
    return warn.mock.calls.map((args) => args.map(String).join(" "));
  }

  it("is silent when the address is unset, blank or valid", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "");
    expect(warnings()).toEqual([]);
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "   ");
    expect(warnings()).toEqual([]);
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "contact@steadum.invalid");
    expect(warnings()).toEqual([]);
  });

  it("names an invalid STEADUM_CONTACT_EMAIL without its value", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", BAD_ADDRESS);
    const lines = warnings();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("STEADUM_CONTACT_EMAIL");
    expect(lines[0]).not.toContain("secret-person");
    expect(lines[0]).not.toContain("nowhere");
  });

  it("ignores a STEADUM_POLICY_DATE left in an old .env, valid or not (POLICY-1)", () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", "contact@steadum.invalid");
    vi.stubEnv("STEADUM_POLICY_DATE", "2026-02-30");
    expect(warnings()).toEqual([]);
    vi.stubEnv("STEADUM_POLICY_DATE", "2026-12-27");
    expect(warnings()).toEqual([]);
  });

  it("runs when the Node.js server starts (instrumentation register), not in the edge runtime", async () => {
    vi.stubEnv("STEADUM_CONTACT_EMAIL", BAD_ADDRESS);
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
