import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

import { currentMachine, resolveWorkers, type Machine } from "./tests/support/parallelism";

// Parallel `make verify` in several worktrees (load 20-40 on 10 cores) made a
// unit test that takes 3.5s alone take 7s and hit the 5s default (HARNESS-4).
/** Budget per unit test (Vitest default: 5s). */
export const UNIT_TEST_TIMEOUT_MS = 15_000;
/** Budget per unit hook (Vitest default: 10s), as for integration. */
export const UNIT_HOOK_TIMEOUT_MS = 30_000;

/**
 * Forked workers for a run (both projects share the pool).
 *
 * - `VITEST_WORKERS` (a positive integer, or `1%`-`100%`) wins.
 * - Otherwise Vitest's own default (cpus - 1) on an idle machine, reduced to
 *   the idle cores, floor(cpus - load), and at least 2. Vitest gives a worker
 *   90s to start and that cannot be configured, so fewer workers on a loaded
 *   machine is the way to keep the start inside it.
 */
export function resolveVitestWorkers(
  env: Readonly<Record<string, string | undefined>>,
  machine: Machine = currentMachine(),
): number | string {
  return resolveWorkers(env, machine, { envName: "VITEST_WORKERS", max: (cpus) => cpus - 1, coresPerWorker: 1 });
}

const alias = {
  "@": fileURLToPath(new URL("./src", import.meta.url)),
  // `server-only` throws outside the react-server condition; tests import
  // server modules directly, so it is stubbed here.
  "server-only": fileURLToPath(new URL("./tests/support/server-only-stub.ts", import.meta.url)),
};

export default defineConfig({
  resolve: { alias },
  test: {
    maxWorkers: resolveVitestWorkers(process.env),
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          environment: "node",
          // Component tests (*.test.tsx) opt into jsdom with a docblock.
          include: ["tests/unit/**/*.test.{ts,tsx}", "src/**/*.test.{ts,tsx}"],
          setupFiles: ["tests/support/ui-setup.ts"],
          testTimeout: UNIT_TEST_TIMEOUT_MS,
          hookTimeout: UNIT_HOOK_TIMEOUT_MS,
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          // One database per run (see tests/support/test-database.ts).
          globalSetup: ["tests/integration/global-setup.ts"],
          testTimeout: 15_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
