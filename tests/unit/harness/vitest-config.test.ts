import { describe, expect, it } from "vitest";

import config, { UNIT_HOOK_TIMEOUT_MS, UNIT_TEST_TIMEOUT_MS, resolveVitestWorkers } from "../../../vitest.config";

// HARNESS-4: under parallel `make verify` (load 20-40 on 10 cores) a unit test
// that takes 3.5s alone took 7s and hit the 5s default; forked workers also
// started slowly. The unit project gets a longer budget and the worker count
// follows the load.
describe("vitest.config", () => {
  const projects = (config.test?.projects ?? []) as { test: { name: string; testTimeout?: number; hookTimeout?: number } }[];
  const unit = projects.find((p) => p.test.name === "unit");

  it("gives unit tests 15s (hooks 30s) instead of the 5s default", () => {
    expect(UNIT_TEST_TIMEOUT_MS).toBe(15_000);
    expect(UNIT_HOOK_TIMEOUT_MS).toBe(30_000);
    expect(unit?.test.testTimeout).toBe(UNIT_TEST_TIMEOUT_MS);
    expect(unit?.test.hookTimeout).toBe(UNIT_HOOK_TIMEOUT_MS);
  });

  it("sets maxWorkers explicitly from the machine's load", () => {
    expect(config.test?.maxWorkers).toBeDefined();
    expect(config.test?.maxWorkers).toEqual(resolveVitestWorkers(process.env));
  });
});

describe("resolveVitestWorkers", () => {
  it("honours VITEST_WORKERS and rejects an invalid one", () => {
    expect(resolveVitestWorkers({ VITEST_WORKERS: "4" }, { cpus: 10, load1: 45 })).toBe(4);
    expect(resolveVitestWorkers({ VITEST_WORKERS: "50%" }, { cpus: 10, load1: 0 })).toBe("50%");
    expect(() => resolveVitestWorkers({ VITEST_WORKERS: "0" }, { cpus: 10, load1: 0 })).toThrow(/VITEST_WORKERS/);
  });

  it("keeps Vitest's own default (cpus - 1) on an idle machine", () => {
    expect(resolveVitestWorkers({}, { cpus: 10, load1: 0 })).toBe(9);
    expect(resolveVitestWorkers({}, { cpus: 10, load1: 1 })).toBe(9);
  });

  it("uses the idle cores under load, down to 2", () => {
    expect(resolveVitestWorkers({}, { cpus: 10, load1: 1.01 })).toBe(8);
    expect(resolveVitestWorkers({}, { cpus: 10, load1: 6 })).toBe(4);
    expect(resolveVitestWorkers({}, { cpus: 10, load1: 8 })).toBe(2);
    expect(resolveVitestWorkers({}, { cpus: 10, load1: 8.01 })).toBe(2);
    expect(resolveVitestWorkers({}, { cpus: 10, load1: 40 })).toBe(2);
    expect(resolveVitestWorkers({}, { cpus: 2, load1: 40 })).toBe(1);
  });
});
