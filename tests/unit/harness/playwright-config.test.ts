import { describe, expect, it } from "vitest";

import config, { E2E_EXPECT_TIMEOUT_MS, E2E_TEST_TIMEOUT_MS, resolveE2eWorkers } from "../../../playwright.config";

// HARNESS-4: several worktrees run `make verify` at once (load average 40-50
// on 10 cores). The E2E config must tolerate that load without retries.
describe("playwright.config", () => {
  it("waits 10s for each expect and 60s per test, and never retries", () => {
    expect(E2E_EXPECT_TIMEOUT_MS).toBe(10_000);
    expect(E2E_TEST_TIMEOUT_MS).toBe(60_000);
    expect(config.expect?.timeout).toBe(E2E_EXPECT_TIMEOUT_MS);
    expect(config.timeout).toBe(E2E_TEST_TIMEOUT_MS);
    expect(config.retries).toBe(0);
  });

  it("sets workers explicitly instead of the Playwright default", () => {
    expect(config.workers).toBeDefined();
    expect(config.workers).toEqual(resolveE2eWorkers(process.env));
  });
});

describe("resolveE2eWorkers", () => {
  const idle = { cpus: 10, load1: 0 };

  it("honours E2E_WORKERS as a count or a percentage", () => {
    expect(resolveE2eWorkers({ E2E_WORKERS: "3" }, idle)).toBe(3);
    expect(resolveE2eWorkers({ E2E_WORKERS: "1" }, { cpus: 10, load1: 45 })).toBe(1);
    expect(resolveE2eWorkers({ E2E_WORKERS: "25%" }, idle)).toBe("25%");
    expect(resolveE2eWorkers({ E2E_WORKERS: "100%" }, idle)).toBe("100%");
    expect(resolveE2eWorkers({ E2E_WORKERS: " 8 " }, { cpus: 10, load1: 45 })).toBe(8);
  });

  it("rejects an invalid E2E_WORKERS instead of silently falling back", () => {
    for (const bad of ["0", "-1", "abc", "1.5", "0%", "101%", "%"]) {
      expect(() => resolveE2eWorkers({ E2E_WORKERS: bad }, idle), bad).toThrow(/E2E_WORKERS/);
    }
  });

  it("treats an empty E2E_WORKERS as unset", () => {
    expect(resolveE2eWorkers({ E2E_WORKERS: "" }, idle)).toBe(5);
  });

  it("uses half of the CPUs on an idle machine", () => {
    expect(resolveE2eWorkers({}, idle)).toBe(5);
    expect(resolveE2eWorkers({}, { cpus: 16, load1: 0 })).toBe(8);
  });

  it("shrinks with the load average, down to 2", () => {
    // Each step sits exactly on floor((cpus - load) / 2) and just past it.
    expect(resolveE2eWorkers({}, { cpus: 10, load1: 0.01 })).toBe(4);
    expect(resolveE2eWorkers({}, { cpus: 10, load1: 2 })).toBe(4);
    expect(resolveE2eWorkers({}, { cpus: 10, load1: 4 })).toBe(3);
    expect(resolveE2eWorkers({}, { cpus: 10, load1: 4.01 })).toBe(2);
    expect(resolveE2eWorkers({}, { cpus: 10, load1: 6 })).toBe(2);
    expect(resolveE2eWorkers({}, { cpus: 10, load1: 10 })).toBe(2);
    expect(resolveE2eWorkers({}, { cpus: 10, load1: 45 })).toBe(2);
  });

  it("never exceeds half of the CPUs or drops below 1", () => {
    expect(resolveE2eWorkers({}, { cpus: 2, load1: 40 })).toBe(1);
    expect(resolveE2eWorkers({}, { cpus: 1, load1: 0 })).toBe(1);
    expect(resolveE2eWorkers({}, { cpus: 3, load1: 0 })).toBe(1);
  });
});
