import { defineConfig, devices } from "@playwright/test";

import { currentMachine, resolveWorkers, type Machine } from "./tests/support/parallelism";

// Several worktrees run `make verify` at the same time on one machine (load
// average 40-50 on 10 cores). Under that load the default 5s expect timed out
// on screens that were correct (HARNESS-4), so waits are longer and the worker
// count follows the load. Retries stay 0: a flaky test must fail, not pass on a
// second try.

/** How long each `expect` polls before failing (Playwright default: 5s). */
export const E2E_EXPECT_TIMEOUT_MS = 10_000;
/** Budget per test, so several 10s waits in one test are not cut short (default: 30s). */
export const E2E_TEST_TIMEOUT_MS = 60_000;

/**
 * Worker count for this run.
 *
 * - `E2E_WORKERS` (a positive integer, or `1%`-`100%` of the CPUs) wins.
 * - Otherwise half of the CPUs on an idle machine, reduced by the 1-minute
 *   load average: floor((cpus - load) / 2), at least 2 (1 on a 1-3 core
 *   machine) and at most half of the CPUs. Each worker drives a browser
 *   against the one app server of this run, so piling workers onto a busy
 *   machine only makes every page slower.
 */
export function resolveE2eWorkers(
  env: Readonly<Record<string, string | undefined>>,
  machine: Machine = currentMachine(),
): number | string {
  return resolveWorkers(env, machine, {
    envName: "E2E_WORKERS",
    max: (cpus) => Math.floor(cpus / 2),
    coresPerWorker: 2,
  });
}

// The app is started by tests/e2e/global-setup.ts on a free port with a
// per-run database; tests read the URL through tests/e2e/fixtures.ts.
// `make e2e` runs `next build` first, so this always targets a production build.
export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: true,
  workers: resolveE2eWorkers(process.env),
  forbidOnly: true,
  retries: 0,
  timeout: E2E_TEST_TIMEOUT_MS,
  expect: { timeout: E2E_EXPECT_TIMEOUT_MS },
  reporter: [["list"]],
  outputDir: "test-results",
  // Visual baselines (tests/e2e/visual, B-062) are per platform: made and compared on macOS.
  snapshotPathTemplate: "{testDir}/{testFileDir}/__screenshots__/{platform}/{arg}{ext}",
  use: {
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
});
