import { afterEach, describe, expect, it, vi } from "vitest";

import { randomBytes } from "node:crypto";

import { adminEmail, adminEmailProblem, devLoginEnabled, isAllowedEmail, parseAllowedEmails, sessionSecret, sessionSecretProblem } from "@/server/auth/config";

import { startupProblems } from "../../../deploy/container/bootstrap";

afterEach(() => vi.unstubAllEnvs());

describe("STEADUM_ADMIN_EMAIL (INV-2: exactly one admin)", () => {
  it("is one address, trimmed and lower-cased; unset or empty means no admin", () => {
    vi.stubEnv("STEADUM_ADMIN_EMAIL", " Owner@Example.com ");
    expect(adminEmail()).toBe("owner@example.com");
    vi.stubEnv("STEADUM_ADMIN_EMAIL", "");
    expect(adminEmail()).toBeUndefined();
    expect(adminEmailProblem(undefined)).toBeNull();
  });

  it("refuses more than one address, or something that is not an address, without quoting it", () => {
    for (const value of ["a@example.com,b@example.com", "a@example.com, ,b@example.com", "not-an-address"]) {
      const problem = adminEmailProblem(value);
      expect(problem, value).toMatch(/^STEADUM_ADMIN_EMAIL /);
      expect(problem).not.toContain("example.com");
      vi.stubEnv("STEADUM_ADMIN_EMAIL", value);
      expect(() => adminEmail()).toThrow(/STEADUM_ADMIN_EMAIL/);
    }
    expect(adminEmailProblem("a@example.com,")).toBeNull();
  });

  it("stops the container at start-up when it holds more than one address", () => {
    const base = { DATABASE_URL: "postgres://x@db/steadum", SESSION_SECRET: randomBytes(32).toString("hex") };
    expect(startupProblems({ ...base, STEADUM_ADMIN_EMAIL: "owner@example.com" })).toEqual([]);
    expect(startupProblems({ ...base, STEADUM_ADMIN_EMAIL: "owner@example.com,second@example.com" })).toEqual(["STEADUM_ADMIN_EMAIL must hold exactly one address"]);
  });
});

describe("allow-list", () => {
  it("is comma separated, trimmed and case-insensitive", () => {
    const list = parseAllowedEmails(" Owner@Example.com ,second@example.com,, ");
    expect(isAllowedEmail("owner@example.COM", list)).toBe(true);
    expect(isAllowedEmail("second@example.com", list)).toBe(true);
    expect(isAllowedEmail("third@example.com", list)).toBe(false);
  });

  it("allows nobody when empty or unset", () => {
    expect(isAllowedEmail("owner@example.com", parseAllowedEmails(undefined))).toBe(false);
    expect(isAllowedEmail("", parseAllowedEmails(""))).toBe(false);
  });
});

describe("devLoginEnabled", () => {
  it("is on only outside production with DEV_LOGIN=1", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_LOGIN", "1");
    expect(devLoginEnabled()).toBe(true);
    vi.stubEnv("DEV_LOGIN", "true");
    expect(devLoginEnabled()).toBe(false);
    vi.stubEnv("DEV_LOGIN", "");
    expect(devLoginEnabled()).toBe(false);
  });

  it("is off in production even with DEV_LOGIN=1", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEV_LOGIN", "1");
    expect(devLoginEnabled()).toBe(false);
  });
});

describe("sessionSecret", () => {
  const HEX = randomBytes(32).toString("hex");

  it("requires a valid secret in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "");
    expect(() => sessionSecret()).toThrow(/SESSION_SECRET is not set/);
    vi.stubEnv("SESSION_SECRET", "short");
    expect(() => sessionSecret()).toThrow(/SESSION_SECRET/);
    vi.stubEnv("SESSION_SECRET", "replace-through-secret-provisioning");
    expect(() => sessionSecret()).toThrow(/placeholder/);
    vi.stubEnv("SESSION_SECRET", HEX);
    expect(sessionSecret()).toBe(HEX);
  });

  it("falls back to a fixed development secret outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SESSION_SECRET", "");
    expect(sessionSecret().length).toBeGreaterThanOrEqual(32);
  });

  it("does not accept the development fallback as a production secret", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SESSION_SECRET", "");
    const devValue = sessionSecret();
    expect(sessionSecretProblem(devValue)).toMatch(/placeholder or the development value/);
  });
});

describe("sessionSecretProblem (SEC-6)", () => {
  it.each([
    ["openssl rand -hex 32", randomBytes(32).toString("hex")],
    ["openssl rand -base64 32", randomBytes(32).toString("base64")],
    ["base64url without padding", randomBytes(32).toString("base64url")],
    ["more than 32 bytes", randomBytes(48).toString("hex")],
  ])("accepts %s", (_label, value) => {
    expect(sessionSecretProblem(value)).toBeNull();
  });

  it.each([
    ["unset", undefined, /not set/],
    ["empty", "", /not set/],
    ["the env.example placeholder", "replace-through-secret-provisioning", /placeholder/],
    ["31 bytes of hex", randomBytes(31).toString("hex"), /at least 32 random bytes/],
    ["31 bytes of base64url", randomBytes(31).toString("base64url"), /at least 32 random bytes/],
    ["a passphrase with spaces", "correct horse battery staple and a long tail", /at least 32 random bytes/],
    ["the old 32-character rule's minimum", "x".repeat(32), /at least 32 random bytes/],
    ["a repeated hex digit", "a".repeat(64), /not random enough/],
    ["a short repeated pattern", "abcd".repeat(16), /not random enough/],
  ])("rejects %s", (_label, value, reason) => {
    expect(sessionSecretProblem(value)).toMatch(reason);
  });

  it("never quotes the value in its reason", () => {
    const value = "abcd".repeat(16);
    expect(sessionSecretProblem(value)).not.toContain(value);
  });
});
