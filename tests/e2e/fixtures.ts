import { test as base, expect } from "@playwright/test";

import { uniqueClientAddress } from "./support/client-address";
import { guardContext, guardNewContexts, settleNetworkChecks } from "./support/network-guard";

/**
 * The server port is chosen at run time in global-setup, after the config has
 * been evaluated, so `baseURL` is injected here from the environment that
 * global-setup exported.
 *
 * Every test's requests (its browser context, `page.request` and `request`)
 * name a client address of their own, so a refused sign-in in one test never
 * spends the login budget of another (support/client-address.ts, FIX-31).
 *
 * Every browser context of a test (its `context` and each
 * `browser.newContext()`) stays on this machine: requests to other hosts are
 * stopped, Google's sign-in script gets an inert stand-in, and a test that
 * tried to leave fails at teardown (support/network-guard.ts, FIX-38).
 */
export const test = base.extend<{ networkViolations: string[]; guardedNewContexts: void }>({
  baseURL: async ({}, provide) => {
    const url = process.env.E2E_BASE_URL;
    if (!url) throw new Error("E2E_BASE_URL is not set; global-setup did not run");
    await provide(url);
  },
  extraHTTPHeaders: async ({ extraHTTPHeaders }, provide) => {
    await provide({ ...extraHTTPHeaders, "x-forwarded-for": uniqueClientAddress() });
  },
  /** What left (or tried to leave) this machine during the test; torn down last, so it sees every context's requests. */
  networkViolations: async ({}, provide) => {
    const violations: string[] = [];
    await provide(violations);
    await settleNetworkChecks(violations);
    expect(violations, "E2E requests must stay on this machine (tests/e2e/support/network-guard.ts)").toEqual([]);
  },
  context: async ({ context, networkViolations }, provide) => {
    await guardContext(context, networkViolations);
    await provide(context);
  },
  guardedNewContexts: [
    async ({ browser, networkViolations }, provide) => {
      const restore = guardNewContexts(browser, networkViolations);
      try {
        await provide();
      } finally {
        restore();
      }
    },
    { auto: true },
  ],
});

export { expect };
