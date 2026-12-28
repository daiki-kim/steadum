import { defineConfig, devices } from "@playwright/test";

/**
 * E2E against the development build (`next dev`, React StrictMode), the build
 * the PO opens with `make up` (QA-1). The main suite targets the production
 * build (playwright.config.ts), where StrictMode does not remount effects, so
 * defects that only show in development are checked here. `make verify` runs
 * it right after the production E2E (HARNESS-8); alone:
 *
 *   make e2e-dev   (npm run e2e:dev)
 *
 * global-setup.ts starts `next dev` on a free port against a database made for
 * the run; the specs are `*.dev-spec.ts` so the production suite skips them.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.dev-spec.ts",
  globalSetup: "./global-setup.ts",
  // One dev server compiles each route on first use; tests share it in order.
  workers: 1,
  forbidOnly: true,
  retries: 0,
  // First compiles of a route in `next dev` take tens of seconds.
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  outputDir: "../../../../test-results/dev-build",
  use: { trace: "retain-on-failure", navigationTimeout: 120_000 },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
